//! Serialising a `lopdf::Object` back to PDF bytes.
//!
//! ## ⚠⚠ WHY THIS EXISTS WHEN lopdf ALREADY HAS A WRITER
//!
//! `lopdf`'s `Writer::write_object` is exactly this function and it is **not
//! public** — `mod writer;` is private and `lib.rs` re-exports only `Document`,
//! `Dictionary`, `Object`, `Stream` and friends. So the choice is to fork the
//! crate, re-serialise the whole document through `Document::save_to`, or write
//! the one function.
//!
//! ⚠ Re-serialising is the thing `pdf/mod.rs` exists to avoid: it moves every
//! byte in the file and invalidates every `/ByteRange` in it. That rules out the
//! second option on the module's own terms, and the invariant is better stated
//! by owning sixty lines than by depending on a private path.
//!
//! ## ⚠⚠⚠ IT REFUSES STREAMS, AND THAT IS THE FEATURE
//!
//! A stream carries `/Length` — which must agree with the bytes that follow —
//! and possibly `/Filter`, whose data we would have to re-encode. Signing needs
//! to rewrite the **catalog** and a **page**, and both are plain dictionaries.
//! An appended stream we serialised carelessly would produce a file that opens
//! and is silently wrong, which is the failure mode this whole module is built
//! against. So a stream is `Unsupported` by name.

use lopdf::{Object, StringFormat};

use super::{PdfError, Result};

/// Serialise one object into `out`.
pub fn write(object: &Object, out: &mut Vec<u8>) -> Result<()> {
    match object {
        Object::Null => out.extend_from_slice(b"null"),
        Object::Boolean(v) => out.extend_from_slice(if *v { b"true" } else { b"false" }),
        Object::Integer(v) => out.extend_from_slice(v.to_string().as_bytes()),
        /*
         * ⚠ A PDF real has no exponent form. `f64`'s Display gives `1e-7` for
         * small values, which is a token no PDF parser accepts — it reads as the
         * name-less sequence `1e` and then `-7`. Fixed notation, then the
         * trailing zeros trimmed so an integral value does not gain a `.0` it
         * did not have.
         */
        Object::Real(v) => {
            let mut s = format!("{v:.6}");
            if s.contains('.') {
                while s.ends_with('0') {
                    s.pop();
                }
                if s.ends_with('.') {
                    s.pop();
                }
            }
            out.extend_from_slice(s.as_bytes());
        }
        Object::Name(name) => {
            out.push(b'/');
            /*
             * ⚠⚠ `#`-ESCAPING IS NOT OPTIONAL, and getting it wrong is silent.
             * A name containing a space, a delimiter or a `#` must be written
             * as `#XX` or the name ENDS EARLY and the rest becomes stray
             * tokens. `/Adobe.PPKLite` is fine; a field name someone typed is
             * not necessarily.
             */
            for &b in name.iter() {
                let plain = b.is_ascii_alphanumeric()
                    || matches!(b, b'.' | b'-' | b'_' | b'+' | b':' | b'@' | b'$' | b'*');
                if plain {
                    out.push(b);
                } else {
                    out.extend_from_slice(format!("#{b:02X}").as_bytes());
                }
            }
        }
        Object::String(bytes, StringFormat::Literal) => {
            out.push(b'(');
            // ⚠ Backslash FIRST. Escaping the parens first would then escape the
            // backslashes we just added, doubling them.
            for &b in bytes.iter() {
                match b {
                    b'\\' | b'(' | b')' => {
                        out.push(b'\\');
                        out.push(b);
                    }
                    b'\r' => out.extend_from_slice(b"\\r"),
                    _ => out.push(b),
                }
            }
            out.push(b')');
        }
        Object::String(bytes, StringFormat::Hexadecimal) => {
            out.push(b'<');
            for &b in bytes.iter() {
                out.extend_from_slice(format!("{b:02X}").as_bytes());
            }
            out.push(b'>');
        }
        Object::Array(items) => {
            out.push(b'[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(b' ');
                }
                write(item, out)?;
            }
            out.push(b']');
        }
        Object::Dictionary(dict) => {
            out.extend_from_slice(b"<<");
            for (key, value) in dict.iter() {
                write(&Object::Name(key.to_vec()), out)?;
                // ⚠ A space after every key. `/Type/Sig` is legal, but
                // `/Size 3` written as `/Size3` is a DIFFERENT KEY — the
                // separator is only optional before a delimiter.
                out.push(b' ');
                write(value, out)?;
                out.push(b'\n');
            }
            out.extend_from_slice(b">>");
        }
        Object::Reference((id, gen)) => {
            out.extend_from_slice(format!("{id} {gen} R").as_bytes());
        }
        Object::Stream(_) => {
            return Err(PdfError::Unsupported(
                "cannot re-serialise a stream object — see pdf/objects.rs".into(),
            ))
        }
    }
    Ok(())
}

/// A PDF **text string**, encoded so a reader shows what was meant.
///
/// ## ⚠⚠⚠ RAW UTF-8 IN A PDF STRING IS MOJIBAKE, AND ACROBAT SHOWED IT TO US
///
/// A PDF literal string is PDFDocEncoding — a Latin-1 superset — **not UTF-8**.
/// Writing `§` as its two UTF-8 bytes made Acrobat display the signature's
/// reason as `Â§H6.5`, because it decoded each byte as its own character.
/// Non-ASCII text must be UTF-16BE with a `FEFF` byte-order mark instead.
///
/// ⚠ Found 2026-09-09 by reading a real reader's rendering of our own output.
/// Nothing in this repo's tests could have shown it: every fixture string was
/// ASCII, and ASCII is the one case where the wrong rule gives the right answer.
///
/// ⚠ ASCII stays a LITERAL string. A UTF-16BE hex string is correct for it too,
/// but it doubles the size of every name and reason and makes the file
/// unreadable to anyone opening it in a text editor — which is how most of this
/// module gets debugged.
pub fn text_string(text: &str) -> Object {
    if text.is_ascii() {
        return Object::String(text.as_bytes().to_vec(), StringFormat::Literal);
    }
    let mut bytes = vec![0xFE, 0xFF];
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_be_bytes());
    }
    // ⚠ HEX, not literal: UTF-16BE is full of NULs and parentheses-valued bytes,
    // and escaping them into a literal string is a second thing to get wrong.
    Object::String(bytes, StringFormat::Hexadecimal)
}

/// Serialise to a fresh buffer.
pub fn to_bytes(object: &Object) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    write(object, &mut out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::Dictionary;

    fn s(o: &Object) -> String {
        String::from_utf8(to_bytes(o).unwrap()).unwrap()
    }

    #[test]
    fn scalars() {
        assert_eq!(s(&Object::Null), "null");
        assert_eq!(s(&Object::Boolean(true)), "true");
        assert_eq!(s(&Object::Integer(-42)), "-42");
        assert_eq!(s(&Object::Reference((7, 0))), "7 0 R");
    }

    /// ⚠ The defect this guards is invisible in the common case: `{}`'s Display
    /// only reaches for `e` notation at extremes, so a naive writer passes every
    /// test written with round numbers.
    #[test]
    fn a_real_never_uses_exponent_notation() {
        assert_eq!(s(&Object::Real(0.0000001)), "0");
        assert_eq!(s(&Object::Real(1.5)), "1.5");
        assert_eq!(s(&Object::Real(3.0)), "3");
        assert!(!s(&Object::Real(1e-7)).contains('e'));
    }

    #[test]
    fn a_name_with_a_delimiter_is_hash_escaped() {
        assert_eq!(s(&Object::Name(b"Adobe.PPKLite".to_vec())), "/Adobe.PPKLite");
        assert_eq!(s(&Object::Name(b"two words".to_vec())), "/two#20words");
        assert_eq!(s(&Object::Name(b"a/b".to_vec())), "/a#2Fb");
        // ⚠ The escape character itself, or a round trip re-escapes forever.
        assert_eq!(s(&Object::Name(b"a#b".to_vec())), "/a#23b");
    }

    #[test]
    fn a_literal_string_escapes_the_backslash_before_the_parens() {
        let o = Object::String(b"a\\(b)".to_vec(), StringFormat::Literal);
        assert_eq!(s(&o), r"(a\\\(b\))");
    }

    #[test]
    fn a_dictionary_separates_its_keys() {
        let mut d = Dictionary::new();
        d.set("Size", Object::Integer(3));
        let out = s(&Object::Dictionary(d));
        assert!(out.contains("/Size 3"), "{out}");
        assert!(!out.contains("/Size3"), "the separator is not optional here");
    }

    #[test]
    fn ascii_text_stays_a_readable_literal_string() {
        assert_eq!(s(&text_string("Rose (Amalgative)")), r"(Rose \(Amalgative\))");
    }

    /**
     * ⚠⚠ The case Acrobat rendered as `Â§H6.5`. A PDF literal string is
     * PDFDocEncoding, not UTF-8, so non-ASCII must go out as UTF-16BE behind a
     * `FEFF` mark. ⚠ Every fixture string in this repo was ASCII, which is the
     * one case where the wrong rule gives the right answer — so no test could
     * have found it and a reader did.
     */
    #[test]
    fn non_ascii_text_becomes_utf16be_with_a_byte_order_mark() {
        let out = s(&text_string("§H6.5"));
        assert!(out.starts_with("<FEFF"), "{out}");
        // §  = U+00A7, then 'H' '6' '.' '5'
        assert_eq!(out, "<FEFF00A700480036002E0035>");
    }

    /// ⚠⚠ The refusal is asserted, not assumed. A stream that serialised as
    /// "something plausible" would produce a file that opens and is wrong.
    #[test]
    fn a_stream_is_refused_by_name() {
        let st = lopdf::Stream::new(Dictionary::new(), vec![1, 2, 3]);
        let err = to_bytes(&Object::Stream(st)).unwrap_err();
        assert!(matches!(err, PdfError::Unsupported(_)), "{err:?}");
        assert!(err.to_string().contains("stream"));
    }
}
