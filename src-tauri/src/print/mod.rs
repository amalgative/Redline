//! Printer enumeration and spooling — `spec_hard.md` §H3.1/§H3.3.
//!
//! ⚠⚠ **This module spools a file; it never composes one.** §H3.1 decided that
//! printing is *"an export followed by a spool"*: TypeScript composes the exact
//! bytes and hands this a path. Nothing here knows about pages, scale or
//! markups, and adding that knowledge would put half the print pipeline behind a
//! platform boundary where it cannot be tested.
//!
//! ⚠ **THIS FILE IS VENDORED AND BYTE-COMPARED, so it must not name a module
//! only one of its repos has.** The composer is `engine/print/compose.ts` in the
//! Editor and `engine/export/plotPdf.ts` in Draft. These lines said `compose.ts`
//! three times, which was correct where the file was written and dead where it
//! was vendored — and the guard that keeps the two copies identical is exactly
//! what stopped either side fixing it alone. Found 2026-08-14 by a comment sweep
//! looking for names that resolve nowhere.
//!
//! ⚠⚠ **`print-scaling` IS THE 1:1 PROMISE, and it lives here rather than in
//! the bytes.** CUPS scales a job to the destination media by default, so a
//! faithfully-composed 36×24 sheet sent to a letter printer comes out shrunk —
//! and §H3.3's gate is that a drawing printed at `mode: "actual"` measures the
//! same distance under a physical ruler as its own scale bar claims. Composing
//! correctly and spooling with the default scaling would fail that gate while
//! every byte in the file was right.
//!
//! ⚠ Arguments are passed as ARGV, never through a shell. A printer name is
//! user-supplied text and `sh -c` would make it executable.

use std::process::Command;

/// A printer the user can send to.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct PrinterInfo {
    /// Queue name as the spooler knows it — what `lp -d` takes.
    pub id: String,
    /// Human label; equals `id` on CUPS, which has no separate display name.
    pub name: String,
    pub is_default: bool,
    /// Media the queue advertises. Empty when the platform does not say.
    pub media: Vec<String>,
}

/// How to spool. Mirrors the TypeScript `SpoolOptions`.
#[derive(serde::Deserialize, Debug)]
pub struct SpoolOptions {
    pub copies: u32,
    pub collate: bool,
    /// "none" | "long" | "short"
    pub duplex: String,
    /// Which INPUT TRAY to draw paper from, or None for the queue's default.
    ///
    /// ⚠⚠ **A tray is a PPD option name, not an IPP attribute**, and that is
    /// the whole trap. `media-source` is what the IPP model calls it and what
    /// a reader expects to send; the drivers actually installed on a desktop
    /// are PPD-based and call it `InputSlot`, which is what `lpoptions -p q -l`
    /// prints. Sending the IPP spelling to a PPD queue is accepted, logged as
    /// unknown, and quietly ignored — **the job prints from the wrong tray with
    /// no error anywhere**, which is the same shape as `print-scaling` above.
    ///
    /// ⚠ Carried as the option's own STRING, taken verbatim from the list the
    /// queue itself printed. Draft never invents a tray name.
    #[serde(default)]
    pub input_slot: Option<String>,
    pub grayscale: bool,
    /// ⚠ "none" preserves 1:1 and is what `mode: "actual"` must send. "fit"
    /// lets the driver scale — only correct when the composer already decided
    /// the sheet is the media.
    pub scaling: String,
    pub job_name: Option<String>,
}

/// Parse `lpstat -a` output into queue names.
///
/// Each line is `<queue> accepting requests since <date>`; the queue name is the
/// first whitespace-delimited field.
///
/// ⚠ Split out as a pure function so it can be tested without CUPS. The parsing
/// is where this has any chance of being wrong; the `Command` call around it is
/// not something a unit test can exercise anyway.
pub fn parse_lpstat_accepting(out: &str) -> Vec<String> {
    out.lines()
        .filter_map(|l| l.split_whitespace().next())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect()
}

/// Parse the default queue out of `lpstat -d`.
///
/// The line reads `system default destination: <queue>`; when there is no
/// default it reads `no system default destination`, which must yield `None`
/// rather than the word "destination".
pub fn parse_lpstat_default(out: &str) -> Option<String> {
    for line in out.lines() {
        let l = line.trim();
        if l.starts_with("no system default") {
            return None;
        }
        if let Some((_, rest)) = l.split_once("destination:") {
            let name = rest.trim();
            if !name.is_empty() {
                return Some(name.to_string());
            }
        }
    }
    None
}

/// The input trays a queue offers, parsed out of `lpoptions -p <q> -l`.
///
/// ⚠⚠ **PURE, because the parsing is the only part that can be wrong.** The
/// `Command` call around it is not something a unit test can exercise —
/// `parse_lpstat_accepting` above is here for the same reason and says so.
///
/// The line looks like:
///
/// ```text
/// InputSlot/Media Source: *Auto Tray1 Tray2 Manual
/// ```
///
/// ⚠ **The `*` marks the CURRENT choice and is not part of the name.** Left on,
/// Draft would send `-o InputSlot=*Auto` — a value no driver has — and the job
/// would fall back to the default tray, printing correctly from the wrong place
/// with nothing said.
///
/// ⚠ **The keyword before the `/` is the one to match**, not the human label
/// after it: the label is localised, so a German CUPS prints
/// `InputSlot/Papiereinzug:` and a match on the label finds nothing on the
/// machine most likely to need a tray chosen.
///
/// ⚠ Some drivers spell it `MediaSource`. Both are accepted; the first one
/// found wins, because a PPD carrying both would list them as one option under
/// two names rather than as two different trays.
pub fn parse_input_slots(out: &str) -> Vec<String> {
    for line in out.lines() {
        let (key, rest) = match line.split_once(':') {
            Some(pair) => pair,
            None => continue,
        };
        let keyword = key.split('/').next().unwrap_or("").trim();
        if !keyword.eq_ignore_ascii_case("InputSlot") && !keyword.eq_ignore_ascii_case("MediaSource")
        {
            continue;
        }
        let slots: Vec<String> = rest
            .split_whitespace()
            .map(|v| v.trim_start_matches('*').to_string())
            .filter(|v| !v.is_empty())
            .collect();
        if !slots.is_empty() {
            return slots;
        }
    }
    Vec::new()
}

/// Which tray is currently selected on a queue, if the list marks one.
///
/// ⚠ Separate from the list above because the `*` is the only thing that says
/// so, and a caller that wanted the default would otherwise have to re-parse
/// the same line with different rules.
pub fn parse_default_input_slot(out: &str) -> Option<String> {
    for line in out.lines() {
        let (key, rest) = line.split_once(':')?;
        let keyword = key.split('/').next().unwrap_or("").trim();
        if !keyword.eq_ignore_ascii_case("InputSlot") && !keyword.eq_ignore_ascii_case("MediaSource")
        {
            continue;
        }
        return rest
            .split_whitespace()
            .find(|v| v.starts_with('*'))
            .map(|v| v.trim_start_matches('*').to_string());
    }
    None
}

/// Build the `lp` argument vector for a job.
///
/// ⚠ Pure, and tested — this is where a wrong flag silently changes what comes
/// out of the printer, and the `print-scaling` entry is the one that decides
/// whether a scaled drawing is still to scale.
pub fn lp_args(path: &str, printer: &str, o: &SpoolOptions) -> Vec<String> {
    let mut a: Vec<String> = vec!["-d".into(), printer.into()];
    if o.copies > 1 {
        a.push("-n".into());
        a.push(o.copies.to_string());
        // Only meaningful with more than one copy; sending it always is noise
        // that some queues log as an unsupported option.
        a.push("-o".into());
        a.push(format!("collate={}", if o.collate { "true" } else { "false" }));
    }
    let sides = match o.duplex.as_str() {
        "long" => "two-sided-long-edge",
        "short" => "two-sided-short-edge",
        _ => "one-sided",
    };
    a.push("-o".into());
    a.push(format!("sides={}", sides));
    if o.grayscale {
        // ⚠ The DRIVER converts to grey. Rewriting colour operators in the PDF
        // (or rasterising) would degrade a vector drawing to do badly what this
        // does correctly — see the composer's own note on why it is not composed.
        a.push("-o".into());
        a.push("ColorModel=Gray".into());
    }
    // ⚠⚠ The 1:1 promise. Older CUPS ignores an unrecognised option rather than
    // failing the job, so sending it is safe on queues that predate it — the
    // degrade is "scaled as before", not "no print".
    a.push("-o".into());
    a.push(format!(
        "print-scaling={}",
        if o.scaling == "fit" { "fit" } else { "none" }
    ));
    // ⚠ Only when one was chosen. A queue's default tray is usually "Auto",
    // and naming it explicitly is not the same request on every driver.
    if let Some(slot) = &o.input_slot {
        if !slot.is_empty() {
            a.push("-o".into());
            a.push(format!("InputSlot={slot}"));
        }
    }
    if let Some(t) = &o.job_name {
        if !t.is_empty() {
            a.push("-t".into());
            a.push(t.clone());
        }
    }
    a.push(path.into());
    a
}

/// Printers the platform reports.
///
/// ⚠⚠ **An error here is NOT fatal to printing, and the caller depends on
/// that.** §H3.1: *"If enumeration fails, the dialog offers 'Save print-ready
/// PDF…' rather than an empty printer list — the composed artifact is useful on
/// its own, and a dialog that can only fail is worse than one that degrades."*
/// So this returns a descriptive `Err` and the UI turns it into that offer.
#[tauri::command]
pub fn printers_list() -> Result<Vec<PrinterInfo>, String> {
    #[cfg(target_os = "windows")]
    {
        let out = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Get-Printer | Select-Object -ExpandProperty Name",
            ])
            .output()
            .map_err(|e| format!("Could not run Get-Printer: {e}"))?;
        let text = String::from_utf8_lossy(&out.stdout);
        let names: Vec<String> = text
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        if names.is_empty() {
            return Err("Windows reported no printers.".into());
        }
        return Ok(names
            .into_iter()
            .enumerate()
            .map(|(i, name)| PrinterInfo {
                id: name.clone(),
                name,
                // ⚠ Get-Printer does not order by default and the default-printer
                // query is a separate WMI call; claiming the first is default
                // would be a guess, so nothing is claimed.
                is_default: i == usize::MAX,
                media: vec![],
            })
            .collect());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let out = Command::new("lpstat")
            .arg("-a")
            .output()
            .map_err(|e| format!("Could not run lpstat — is CUPS installed? ({e})"))?;
        let queues = parse_lpstat_accepting(&String::from_utf8_lossy(&out.stdout));
        if queues.is_empty() {
            return Err("No printer queues are accepting requests.".into());
        }
        let default = Command::new("lpstat")
            .arg("-d")
            .output()
            .ok()
            .and_then(|o| parse_lpstat_default(&String::from_utf8_lossy(&o.stdout)));
        Ok(queues
            .into_iter()
            .map(|q| PrinterInfo {
                is_default: default.as_deref() == Some(q.as_str()),
                id: q.clone(),
                name: q,
                media: vec![],
            })
            .collect())
    }
}

/// The input trays a queue offers, in the order the queue itself printed them.
///
/// ⚠⚠ **Not fatal, exactly like `printers_list`.** A queue whose options cannot
/// be read still prints — from its default tray — so this answers an EMPTY list
/// rather than an error, and the dialog offers nothing to choose instead of
/// refusing to print. A tray picker that could take the whole plot surface down
/// would be a worse feature than no tray picker.
///
/// ⚠ Windows is not covered and says so by answering empty: the `print` verb
/// takes no options at all there, which `print_spool` already records.
/// The tray this queue uses when nobody chooses one — the `*`-marked default.
///
/// ⚠⚠ **`parse_default_input_slot` was written, tested against real `lpoptions`
/// output, and exposed by nothing** — `cargo`'s own `dead_code` found it in two
/// seconds where no TypeScript sweep could. The cost was on screen: the tray
/// picker listed every slot and pre-selected NONE, so *"absent means the queue's
/// default"* was true and invisible, and a drafter had to pick a tray they did
/// not need in order to learn what would have happened.
///
/// ⚠ Same failure philosophy as `printer_input_slots` beside it: no CUPS, no
/// such queue, or a queue with one tray all answer `None` rather than an error.
/// **A picker that cannot name the default must still print.**
#[tauri::command]
pub fn printer_default_input_slot(printer: String) -> Result<Option<String>, String> {
    #[cfg(not(target_os = "windows"))]
    {
        let out = match Command::new("lpoptions")
            .args(["-p", &printer, "-l"])
            .output()
        {
            Ok(o) => o,
            Err(_) => return Ok(None),
        };
        return Ok(parse_default_input_slot(&String::from_utf8_lossy(&out.stdout)));
    }
    #[cfg(target_os = "windows")]
    {
        let _ = printer;
        return Ok(None);
    }
}

#[tauri::command]
pub fn printer_input_slots(printer: String) -> Result<Vec<String>, String> {
    #[cfg(not(target_os = "windows"))]
    {
        let out = match Command::new("lpoptions")
            .args(["-p", &printer, "-l"])
            .output()
        {
            Ok(o) => o,
            // ⚠ No `lpoptions` on the box is an ordinary state, not a failure:
            // CUPS may not be installed at all.
            Err(_) => return Ok(Vec::new()),
        };
        return Ok(parse_input_slots(&String::from_utf8_lossy(&out.stdout)));
    }
    #[cfg(target_os = "windows")]
    {
        let _ = printer;
        return Ok(Vec::new());
    }
}

/// Send an already-composed PDF to a printer. Returns the spooler's own reply.
///
/// ⚠ The file is spooled as-is. Everything about WHAT is on the page was decided
/// by the composer (`engine/print/compose.ts` in the Editor, `plotPdf.ts` in
/// Draft); the options here are the ones only a driver can honour.
#[tauri::command]
pub fn print_spool(path: String, printer: String, opts: SpoolOptions) -> Result<String, String> {
    if !std::path::Path::new(&path).exists() {
        return Err(format!("Nothing to print: {path} does not exist."));
    }

    #[cfg(target_os = "windows")]
    {
        // ⚠ The `print` verb takes no options — copies, duplex and colour are
        // the driver's defaults here. Stated rather than silently dropped: a
        // Windows user who asks for 3 copies gets 1 until this grows a real
        // backend, and the TS wrapper reports that.
        let _ = &opts;
        let out = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Start-Process",
                "-FilePath",
                &path,
                "-Verb",
                "Print",
                "-PassThru",
            ])
            .output()
            .map_err(|e| format!("Could not spool: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        return Ok("Sent to the printer.".into());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let args = lp_args(&path, &printer, &opts);
        let out = Command::new("lp")
            .args(&args)
            .output()
            .map_err(|e| format!("Could not run lp — is CUPS installed? ({e})"))?;
        if !out.status.success() {
            // ⚠ The spooler's OWN message, not a summary of it: `lp` names the
            // queue and the reason, and a user who is told "printing failed"
            // has nothing to act on.
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                format!("lp exited with status {}", out.status)
            } else {
                err
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts() -> SpoolOptions {
        SpoolOptions {
            copies: 1,
            collate: true,
            duplex: "none".into(),
            grayscale: false,
            scaling: "none".into(),
            job_name: None,
            input_slot: None,
        }
    }

    /// What `lpoptions -p <q> -l` prints on a queue with trays.
    const LPOPTIONS: &str = "PageSize/Media Size: *Letter A4 Legal\n\
        InputSlot/Media Source: *Auto Tray1 Tray2 Manual\n\
        Duplex/Two-Sided Printing: *DuplexNoTumble None\n";

    /// ⚠⚠ **REAL OUTPUT, captured verbatim from this machine's own queue**
    /// (`lpoptions -p HL-L2300D-series -l`, a Brother HL-L2300D on CUPS,
    /// 2026-08-14) — the hermetic-fixture pattern this repo uses for DXF, for
    /// the same reason: a parser tested only against a string its author wrote
    /// is a parser tested against its author's beliefs.
    ///
    /// ⚠ Note `Tray3` and `MPTray`, which the invented fixture above does not
    /// have, and note what they mean: **this is what the QUEUE advertises, not
    /// what the machine physically holds.** The PPD is shared across a series,
    /// so a single-tray printer lists trays it does not have. Draft offers the
    /// list verbatim rather than pretending to know better — a drafter chooses
    /// the tray they actually loaded.
    const REAL_LPOPTIONS: &str = concat!(
        "PageSize/Media Size: A4 A5 A6 B5 B6 EnvC5 EnvMonarch EnvDL Executive Legal *Letter\n",
        "Resolution/Resolution: *600dpi 1200dpi\n",
        "InputSlot/Media Source: *Auto Tray1 Tray2 Tray3 MPTray Manual\n",
        "MediaType/Media Type: *PLAIN THIN THICK THICKER BOND TRANS ENV ENV-THICK ENV-THIN\n",
        "brlaserEconomode/Toner save mode: *False True\n",
        "Duplex/2-Sided Printing: *None DuplexNoTumble DuplexTumble\n",
    );

    #[test]
    fn reads_a_real_queues_trays_and_skips_its_other_options() {
        assert_eq!(
            parse_input_slots(REAL_LPOPTIONS),
            vec!["Auto", "Tray1", "Tray2", "Tray3", "MPTray", "Manual"]
        );
        assert_eq!(parse_default_input_slot(REAL_LPOPTIONS).as_deref(), Some("Auto"));
    }

    #[test]
    fn does_not_mistake_another_option_for_the_tray_list() {
        // ⚠ The control, and it has teeth: `PageSize` comes FIRST and is also a
        // `Keyword/Label: *starred values` line. A parser that took the first
        // such line would answer `A4 A5 A6 …` — paper NAMES offered as trays,
        // every one of them a value `InputSlot` has never heard of, and every
        // job silently printing from the default tray.
        let slots = parse_input_slots(REAL_LPOPTIONS);
        assert!(!slots.iter().any(|s| s == "Letter" || s == "A4"), "{slots:?}");
        assert!(!slots.iter().any(|s| s == "600dpi" || s == "PLAIN"), "{slots:?}");
    }

    #[test]
    fn reads_the_trays_a_queue_offers() {
        assert_eq!(
            parse_input_slots(LPOPTIONS),
            vec!["Auto", "Tray1", "Tray2", "Manual"]
        );
    }

    #[test]
    fn the_star_marks_the_current_choice_and_is_not_part_of_the_name() {
        // ⚠ Left on, Draft would send `InputSlot=*Auto` — a value no driver
        // has — and the job would print from the DEFAULT tray with nothing
        // said. The wrong paper, and no error anywhere to explain it.
        assert!(parse_input_slots(LPOPTIONS).iter().all(|s| !s.starts_with('*')));
        assert_eq!(parse_default_input_slot(LPOPTIONS).as_deref(), Some("Auto"));
    }

    #[test]
    fn matches_the_keyword_and_not_the_localised_label() {
        // A German CUPS prints the same option under a translated label. Matching
        // the label finds nothing on exactly the machine that needed it.
        let german = "InputSlot/Papiereinzug: *Automatisch Fach1 Fach2\n";
        assert_eq!(
            parse_input_slots(german),
            vec!["Automatisch", "Fach1", "Fach2"]
        );
    }

    #[test]
    fn accepts_the_other_spelling_some_drivers_use() {
        let alt = "MediaSource/Source: *Default Upper Lower\n";
        assert_eq!(parse_input_slots(alt), vec!["Default", "Upper", "Lower"]);
    }

    #[test]
    fn a_queue_with_no_tray_option_answers_an_empty_list() {
        // ⚠ Empty is a real answer and the dialog shows no picker for it —
        // NOT an error, because such a queue prints perfectly well.
        let none = "PageSize/Media Size: *Letter A4\nDuplex/Two-Sided: *None\n";
        assert!(parse_input_slots(none).is_empty());
        assert_eq!(parse_default_input_slot(none), None);
    }

    #[test]
    fn a_tray_reaches_lp_as_the_ppd_option_name() {
        // ⚠⚠ `InputSlot`, not `media-source`. The IPP spelling is accepted by a
        // PPD queue, logged as unknown, and IGNORED — so the job prints from
        // the wrong tray and nothing anywhere reports it.
        let mut o = opts();
        o.input_slot = Some("Tray2".into());
        let a = lp_args("/tmp/j.pdf", "P", &o);
        assert!(a.iter().any(|s| s == "InputSlot=Tray2"), "{a:?}");
        assert!(!a.iter().any(|s| s.starts_with("media-source")), "{a:?}");
    }

    #[test]
    fn no_tray_chosen_sends_no_tray_option_at_all() {
        // The control: a queue's default tray is usually "Auto", and naming it
        // explicitly is not the same request on every driver.
        let a = lp_args("/tmp/j.pdf", "P", &opts());
        assert!(!a.iter().any(|s| s.starts_with("InputSlot")), "{a:?}");
        // And an empty string is the same as none, not an empty option.
        let mut o = opts();
        o.input_slot = Some(String::new());
        assert!(!lp_args("/tmp/j.pdf", "P", &o).iter().any(|s| s.starts_with("InputSlot")));
    }

    #[test]
    fn parses_lpstat_queue_names() {
        let out = "Brother_HL accepting requests since Thu 31 Jul 2026\n\
                   Office_Plotter accepting requests since Wed 30 Jul 2026\n";
        assert_eq!(
            parse_lpstat_accepting(out),
            vec!["Brother_HL".to_string(), "Office_Plotter".to_string()]
        );
    }

    #[test]
    fn ignores_blank_lines_in_lpstat() {
        assert!(parse_lpstat_accepting("\n\n   \n").is_empty());
    }

    #[test]
    fn reads_the_default_queue() {
        assert_eq!(
            parse_lpstat_default("system default destination: Office_Plotter\n"),
            Some("Office_Plotter".to_string())
        );
    }

    /// ⚠ "no system default destination" must not parse as a queue called
    /// "destination" — the caller would mark a printer that does not exist as
    /// the default and preselect it.
    #[test]
    fn no_default_is_none_not_a_bogus_name() {
        assert_eq!(parse_lpstat_default("no system default destination\n"), None);
        assert_eq!(parse_lpstat_default(""), None);
    }

    /// ⚠⚠ The 1:1 promise. Without `print-scaling=none` CUPS shrinks a 36×24
    /// sheet onto letter and §H3.3's ruler gate fails while every byte in the
    /// composed file is correct.
    #[test]
    fn actual_scaling_tells_cups_not_to_scale() {
        let a = lp_args("/tmp/j.pdf", "Plotter", &opts());
        assert!(
            a.windows(2).any(|w| w[0] == "-o" && w[1] == "print-scaling=none"),
            "missing print-scaling=none: {a:?}"
        );
    }

    #[test]
    fn fit_scaling_lets_the_driver_scale() {
        let mut o = opts();
        o.scaling = "fit".into();
        let a = lp_args("/tmp/j.pdf", "Plotter", &o);
        assert!(a.windows(2).any(|w| w[0] == "-o" && w[1] == "print-scaling=fit"));
    }

    /// ⚠ Collate is only sent alongside a copy count — some queues log it as an
    /// unsupported option when there is only one copy to collate.
    #[test]
    fn collate_rides_with_copies_only() {
        let one = lp_args("/tmp/j.pdf", "P", &opts());
        assert!(!one.iter().any(|s| s.starts_with("collate=")));
        let mut o = opts();
        o.copies = 3;
        let many = lp_args("/tmp/j.pdf", "P", &o);
        assert!(many.windows(2).any(|w| w[0] == "-n" && w[1] == "3"));
        assert!(many.iter().any(|s| s == "collate=true"));
    }

    #[test]
    fn duplex_maps_to_the_cups_sides_option() {
        for (mode, want) in [
            ("none", "sides=one-sided"),
            ("long", "sides=two-sided-long-edge"),
            ("short", "sides=two-sided-short-edge"),
        ] {
            let mut o = opts();
            o.duplex = mode.into();
            let a = lp_args("/tmp/j.pdf", "P", &o);
            assert!(a.iter().any(|s| s == want), "{mode} -> {a:?}");
        }
    }

    #[test]
    fn grayscale_is_a_driver_option() {
        let mut o = opts();
        o.grayscale = true;
        assert!(lp_args("/tmp/j.pdf", "P", &o).iter().any(|s| s == "ColorModel=Gray"));
    }

    /// ⚠ The path is the LAST argument and the printer follows `-d`. A shell
    /// would make a printer name executable; argv keeps it inert.
    #[test]
    fn path_is_last_and_printer_follows_dash_d() {
        let a = lp_args("/tmp/a b.pdf", "Weird; rm -rf /", &opts());
        assert_eq!(a[0], "-d");
        assert_eq!(a[1], "Weird; rm -rf /");
        assert_eq!(a.last().unwrap(), "/tmp/a b.pdf");
    }
}
