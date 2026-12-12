//! WebKitGTK's DMA-BUF renderer is turned off when NVIDIA's driver is loaded.
//!
//! FORKED from amalgative_draft (`src-tauri/src/lib.rs`,
//! `disable_dmabuf_renderer_on_nvidia`, verified on the owner's display 2026-08-20).
//!
//! ⚠⚠ **Without this the app opens to a BLANK window on an NVIDIA Linux host** — the
//! title bar appears, the web contents never composite, and the only thing on stderr
//! is `Failed to create GBM buffer of size …: Invalid argument`: WebKit's DMA-BUF path
//! cannot allocate GBM buffers against NVIDIA's driver (the open kernel module
//! included). Nothing in the app is wrong and nothing logs an error of its own.
//! Owner report, 2026-10-01: Redline 0.7.3 opened blank on Linux while Draft, which has
//! carried this since August, did not. ⚠ The dev notes here had said for a month that
//! the window "paints NOTHING" without the variable — as a thing to type by hand.
//!
//! ⚠ **Set in the process rather than in a wrapper or the `.desktop` file**: those
//! each cover one way of starting the app. This runs before the webview exists, so the
//! AppImage, the `.deb`/`.rpm` and a terminal launch are all covered.
//! ⚠ **Gated on the driver.** The DMA-BUF renderer is a real optimisation wherever it
//! works — `nouveau` included, which creates neither path below.
//! ⚠ **An explicit setting always wins**, so `WEBKIT_DISABLE_DMABUF_RENDERER=0` still
//! forces the renderer on for anyone reproducing the blank window.
//! ⚠ Three copies now (Draft, Redline, Sequence). Change one, change all three.

use std::path::Path;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const DMABUF_VAR: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

/// Call before the Tauri builder: the variable is read when the webview is created.
#[cfg(target_os = "linux")]
pub fn disable_dmabuf_renderer_on_nvidia() {
    let already_set = std::env::var_os(DMABUF_VAR).is_some();
    if should_disable(nvidia_driver_present(Path::new("/")), already_set) {
        std::env::set_var(DMABUF_VAR, "1");
    }
}

/// The decision, apart from the environment, so it can be tested on any machine.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn should_disable(nvidia: bool, already_set: bool) -> bool {
    nvidia && !already_set
}

/// Is NVIDIA's own kernel module loaded, judged from `root`?
///
/// ⚠ Takes the filesystem root so it can be TESTED on machines without the hardware.
/// Both paths, because they fail in different directions: `/proc/driver/nvidia` is
/// absent when `procfs` is not mounted the way a container expects, and
/// `/sys/module/nvidia_drm` is the module that owns the GBM path.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn nvidia_driver_present(root: &Path) -> bool {
    root.join("proc/driver/nvidia/version").exists() || root.join("sys/module/nvidia_drm").exists()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    /// ⚠ These run on a machine WITHOUT an NVIDIA card, against a fake root — the
    /// blank window only reproduces on hardware most build hosts do not have.
    fn root(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("amalgative-nvidia-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).expect("temp root");
        p
    }

    fn touch(root: &Path, rel: &str) {
        let full = root.join(rel);
        fs::create_dir_all(full.parent().unwrap()).expect("parent");
        fs::write(&full, "x").expect("touch");
    }

    #[test]
    fn a_host_with_no_nvidia_module_is_left_alone() {
        let r = root("none");
        // A control: the root exists and holds an unrelated module.
        touch(&r, "sys/module/nouveau/uevent");
        assert!(!nvidia_driver_present(&r));
        let _ = fs::remove_dir_all(&r);
    }

    #[test]
    fn the_proc_entry_is_enough() {
        let r = root("proc");
        touch(&r, "proc/driver/nvidia/version");
        assert!(nvidia_driver_present(&r));
        let _ = fs::remove_dir_all(&r);
    }

    #[test]
    fn the_drm_module_alone_is_enough() {
        let r = root("drm");
        touch(&r, "sys/module/nvidia_drm/uevent");
        assert!(nvidia_driver_present(&r));
        let _ = fs::remove_dir_all(&r);
    }

    #[test]
    fn the_renderer_is_turned_off_only_on_nvidia_and_only_when_unset() {
        assert!(should_disable(true, false), "NVIDIA and nothing set: turn it off");
        assert!(!should_disable(false, false), "no NVIDIA: keep the optimisation");
        assert!(!should_disable(true, true), "an explicit setting always wins, =0 included");
        assert!(!should_disable(false, true));
    }

    /// ⚠ The function is worthless if nothing calls it, and only a Linux build
    /// compiles the call. Pinned from the source: it must come BEFORE the builder,
    /// because the variable is read when the webview is created.
    #[test]
    fn run_calls_it_before_the_webview_exists() {
        let lib = include_str!("lib.rs");
        let call = lib.find("webview_gpu::disable_dmabuf_renderer_on_nvidia();").expect("run() does not call it");
        let builder = lib.find("tauri::Builder::default()").expect("no builder in lib.rs");
        assert!(call < builder, "the call must come before the Tauri builder");
        let gate = lib[..call].rfind("#[cfg(target_os = \"linux\")]").expect("the call is not Linux-gated");
        assert!(lib[gate..call].lines().count() <= 2, "the Linux gate must sit directly on the call");
    }

    #[test]
    fn the_variable_is_the_one_webkit_reads() {
        assert_eq!(DMABUF_VAR, "WEBKIT_DISABLE_DMABUF_RENDERER");
    }
}
