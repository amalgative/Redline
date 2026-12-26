//! Zero-dependency ISO 10303-21 (STEP) tokenizer and reference graph.
//!
//! Mirrors `src/engine/model3d/step.ts` for native Rust IFC geometry
//! tessellation (`ifc_geometry.rs`). Never panics on malformed input.

use std::collections::HashMap;

#[derive(Debug, Clone)]
pub enum StepValue {
    Ref(i64),
    Str(String),
    Num(f64),
    Enum(String),
    Unset,
    Derived,
    List(Vec<StepValue>),
    Typed(String, Vec<StepValue>),
}

#[derive(Debug, Clone)]
pub struct StepEntity {
    pub id: i64,
    pub typ: String,
    pub attrs: Vec<StepValue>,
}

#[derive(Debug, Clone)]
pub struct StepFile {
    pub entities: HashMap<i64, StepEntity>,
}

fn decode_text(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    // ISO-8859-1 fallback (every byte maps 1:1 to Unicode U+0000..U+00FF).
    bytes.iter().map(|&b| b as char).collect()
}

/// Strip `/* ... */` comments outside single-quoted strings and return cleaned text.
fn strip_comments(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    let b = src.as_bytes();
    let mut i = 0;
    let mut in_str = false;
    while i < b.len() {
        if in_str {
            if b[i] == b'\'' {
                out.push('\'');
                i += 1;
                if i < b.len() && b[i] == b'\'' {
                    out.push('\'');
                    i += 1;
                } else {
                    in_str = false;
                }
            } else {
                // Copy UTF-8 char safely.
                let ch = src[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
            }
        } else if b[i] == b'\'' {
            in_str = true;
            out.push('\'');
            i += 1;
        } else if b[i] == b'/' && i + 1 < b.len() && b[i + 1] == b'*' {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(b.len());
            out.push(' ');
        } else {
            let ch = src[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

struct Parser<'a> {
    src: &'a str,
    b: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(src: &'a str) -> Self {
        Self { src, b: src.as_bytes(), pos: 0 }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.b.len() && self.b[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.b.get(self.pos).copied()
    }

    fn parse_ident(&mut self) -> String {
        let start = self.pos;
        while self.pos < self.b.len() {
            let c = self.b[self.pos];
            if c.is_ascii_alphanumeric() || c == b'_' {
                self.pos += 1;
            } else {
                break;
            }
        }
        self.src[start..self.pos].to_string()
    }

    fn parse_string(&mut self) -> String {
        // Assumes opening '\''.
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.b.len() {
            let ch = self.b[self.pos];
            if ch == b'\'' {
                self.pos += 1;
                if self.peek() == Some(b'\'') {
                    out.push('\'');
                    self.pos += 1;
                } else {
                    break;
                }
            } else {
                let c = self.src[self.pos..].chars().next().unwrap();
                out.push(c);
                self.pos += c.len_utf8();
            }
        }
        out
    }

    fn parse_number(&mut self) -> f64 {
        let start = self.pos;
        if matches!(self.peek(), Some(b'+' | b'-')) {
            self.pos += 1;
        }
        while self.pos < self.b.len() && self.b[self.pos].is_ascii_digit() {
            self.pos += 1;
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            while self.pos < self.b.len() && self.b[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            while self.pos < self.b.len() && self.b[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        }
        self.src[start..self.pos].parse::<f64>().unwrap_or(0.0)
    }

    fn parse_list(&mut self, depth: usize) -> Vec<StepValue> {
        let mut items = Vec::new();
        if self.peek() != Some(b'(') || depth > 32 {
            return items;
        }
        self.pos += 1;
        loop {
            self.skip_ws();
            match self.peek() {
                None => break,
                Some(b')') => {
                    self.pos += 1;
                    break;
                }
                Some(b',') => {
                    self.pos += 1;
                }
                Some(_) => {
                    items.push(self.parse_value(depth + 1));
                    self.skip_ws();
                    if self.peek() == Some(b',') {
                        self.pos += 1;
                    }
                }
            }
        }
        items
    }

    fn parse_value(&mut self, depth: usize) -> StepValue {
        self.skip_ws();
        match self.peek() {
            None => StepValue::Unset,
            Some(b'$') => {
                self.pos += 1;
                StepValue::Unset
            }
            Some(b'*') => {
                self.pos += 1;
                StepValue::Derived
            }
            Some(b'#') => {
                self.pos += 1;
                let start = self.pos;
                while self.pos < self.b.len() && self.b[self.pos].is_ascii_digit() {
                    self.pos += 1;
                }
                let id = self.src[start..self.pos].parse::<i64>().unwrap_or(-1);
                StepValue::Ref(id)
            }
            Some(b'\'') => StepValue::Str(self.parse_string()),
            Some(b'.') => {
                self.pos += 1;
                let start = self.pos;
                while self.pos < self.b.len() && self.b[self.pos] != b'.' {
                    self.pos += 1;
                }
                let val = self.src[start..self.pos].to_string();
                if self.peek() == Some(b'.') {
                    self.pos += 1;
                }
                StepValue::Enum(val)
            }
            Some(b'(') => StepValue::List(self.parse_list(depth + 1)),
            Some(c) if c.is_ascii_digit() || c == b'-' || c == b'+' => {
                StepValue::Num(self.parse_number())
            }
            Some(c) if c.is_ascii_alphabetic() || c == b'_' => {
                let typ = self.parse_ident().to_ascii_uppercase();
                self.skip_ws();
                if self.peek() == Some(b'(') {
                    StepValue::Typed(typ, self.parse_list(depth + 1))
                } else {
                    StepValue::Enum(typ)
                }
            }
            Some(_) => {
                self.pos += 1;
                StepValue::Unset
            }
        }
    }
}

pub fn read_step(bytes: &[u8]) -> Option<StepFile> {
    let head = decode_text(&bytes[..bytes.len().min(512)]);
    if !head.contains("ISO-10303-21") {
        return None;
    }
    let decoded = decode_text(bytes);
    let cleaned = strip_comments(&decoded);
    let data_pos = cleaned.find("DATA;")? + 5;
    let data_end = cleaned[data_pos..].find("ENDSEC;").map(|o| data_pos + o).unwrap_or(cleaned.len());
    let mut p = Parser::new(&cleaned[data_pos..data_end]);
    let mut entities = HashMap::new();

    while p.pos < p.b.len() {
        p.skip_ws();
        if p.peek() != Some(b'#') {
            p.pos += 1;
            continue;
        }
        p.pos += 1;
        let id_start = p.pos;
        while p.pos < p.b.len() && p.b[p.pos].is_ascii_digit() {
            p.pos += 1;
        }
        let Ok(id) = p.src[id_start..p.pos].parse::<i64>() else {
            continue;
        };
        p.skip_ws();
        if p.peek() != Some(b'=') {
            continue;
        }
        p.pos += 1;
        p.skip_ws();
        if p.peek() == Some(b'(') {
            // Complex instance `#5=(IFCA(...)IFCB(...));` — take the first record.
            p.pos += 1;
            p.skip_ws();
            let typ = p.parse_ident().to_ascii_uppercase();
            p.skip_ws();
            let attrs = if p.peek() == Some(b'(') { p.parse_list(0) } else { Vec::new() };
            entities.entry(id).or_insert(StepEntity { id, typ, attrs });
            // Skip to terminating `;`.
            let mut in_str = false;
            while p.pos < p.b.len() {
                let c = p.b[p.pos];
                p.pos += 1;
                if in_str {
                    if c == b'\'' {
                        if p.peek() == Some(b'\'') { p.pos += 1; } else { in_str = false; }
                    }
                } else if c == b'\'' {
                    in_str = true;
                } else if c == b';' {
                    break;
                }
            }
        } else {
            let typ = p.parse_ident().to_ascii_uppercase();
            p.skip_ws();
            let attrs = if p.peek() == Some(b'(') { p.parse_list(0) } else { Vec::new() };
            entities.entry(id).or_insert(StepEntity { id, typ, attrs });
            // Skip to terminating `;`.
            while p.pos < p.b.len() && p.b[p.pos] != b';' {
                p.pos += 1;
            }
            if p.peek() == Some(b';') {
                p.pos += 1;
            }
        }
    }

    Some(StepFile { entities })
}

#[inline]
pub fn ref_of(v: Option<&StepValue>) -> Option<i64> {
    match v {
        Some(StepValue::Ref(id)) => Some(*id),
        _ => None,
    }
}

pub fn refs_of(v: Option<&StepValue>) -> Vec<i64> {
    match v {
        Some(StepValue::Ref(id)) => vec![*id],
        Some(StepValue::List(items)) => items.iter().filter_map(|i| match i {
            StepValue::Ref(id) => Some(*id),
            _ => None,
        }).collect(),
        _ => Vec::new(),
    }
}

#[inline]
pub fn num_of(v: Option<&StepValue>) -> Option<f64> {
    match v {
        Some(StepValue::Num(n)) if n.is_finite() => Some(*n),
        Some(StepValue::Typed(_, items)) => num_of(items.first()),
        _ => None,
    }
}

#[inline]
pub fn str_of(v: Option<&StepValue>) -> Option<&str> {
    match v {
        Some(StepValue::Str(s)) => Some(s.as_str()),
        Some(StepValue::Typed(_, items)) => str_of(items.first()),
        _ => None,
    }
}

#[inline]
pub fn enum_of(v: Option<&StepValue>) -> Option<&str> {
    match v {
        Some(StepValue::Enum(s)) => Some(s.as_str()),
        _ => None,
    }
}
