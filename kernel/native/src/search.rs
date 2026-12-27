//! Immutable document features. No process-global text or session handles.
//! The JS LRU owns these objects and V8 accounts for their backing storage.
use napi::bindgen_prelude::{External, Float64Array, Uint32Array};
use napi::{Error, Result};
use napi_derive::napi;
use std::collections::{BTreeMap, BTreeSet};

const LARGE_TEXT: usize = 64 * 1024;

// Mirrors search/stemmer.ts, not a general-purpose English stemmer. All
// edits shorten the current ASCII token, so they fit in the input buffer.
fn stem(w: &mut [u8]) -> &[u8] {
    let mut n = w.len();
    if n <= 3 {
        return w;
    }
    if w.ends_with(b"ies") {
        n -= 2;
        w[n - 1] = b'y';
    } else if [b"ses".as_slice(), b"xes", b"zes", b"ches", b"shes"]
        .iter()
        .any(|s| w.ends_with(s))
    {
        n -= 2;
    } else if w.ends_with(b"s") && !w.ends_with(b"ss") {
        n -= 1;
    }
    if n > 5 && w[..n].ends_with(b"ing") {
        n -= 3;
    }
    if n > 4 && w[..n].ends_with(b"ed") {
        n -= 2;
    }
    // The TS -ation and -tion branches also remove exactly the final ion.
    if n > 4 && w[..n].ends_with(b"ion") {
        n -= 3;
    }
    if n > 6 && w[..n].ends_with(b"ment") {
        n -= 4;
    }
    if n > 6 && w[..n].ends_with(b"ness") {
        n -= 4;
    }
    if n > 4 && w[..n].ends_with(b"ly") {
        n -= 2;
    }
    &w[..n]
}

// [a-z][a-z0-9_]*[a-z0-9] or a digit run with at most one decimal part.
fn latin_terms<'a>(mut input: &'a mut [u8], mut add: impl FnMut(&'a [u8])) {
    while let Some(&first) = input.first() {
        let mut n = 1;
        if first.is_ascii_lowercase() {
            while n < input.len() && (input[n].is_ascii_alphanumeric() || input[n] == b'_') {
                n += 1;
            }
            while input[n - 1] == b'_' {
                n -= 1;
            }
        } else if first.is_ascii_digit() {
            while n < input.len() && input[n].is_ascii_digit() {
                n += 1;
            }
            if input.get(n) == Some(&b'.') && input.get(n + 1).is_some_and(u8::is_ascii_digit) {
                n += 2;
                while n < input.len() && input[n].is_ascii_digit() {
                    n += 1;
                }
            }
        }
        let (word, rest) = input.split_at_mut(n);
        if n >= 2 {
            add(stem(word));
        }
        input = rest;
    }
}

// ECMAScript trim whitespace, including BOM but not NEL.
fn space(c: u16) -> bool {
    matches!(c, 9..=13 | 32 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

// Common log/code pairs need one bit, not two heap strings and a Set slot.
// Use a sorted sparse array for short documents and all other scripts.
struct Grams {
    rows: u128,
    ascii: Box<[u128]>,
    other: Box<[u32]>,
}

impl Grams {
    fn new(text: &str) -> Self {
        let mut ascii = if text.len() >= 512 {
            vec![0u128; 96]
        } else {
            vec![]
        };
        let mut rows = 0u128;
        let mut other = Vec::new();
        let mut unique = BTreeSet::new();
        let mut prev = 32;
        for c in text.encode_utf16() {
            if !ascii.is_empty() && (33..128).contains(&prev) && (33..128).contains(&c) {
                rows |= 1u128 << prev;
                ascii[prev as usize - 32] |= 1u128 << c;
            } else if !space(prev) && !space(c) {
                let pair = (u32::from(prev) << 16) | u32::from(c);
                if text.len() > LARGE_TEXT {
                    unique.insert(pair);
                } else {
                    other.push(pair);
                }
            }
            prev = c;
        }
        // Most prose uses only a fraction of the ASCII alphabet. The mask
        // maps each present leading code unit to its compacted row below.
        ascii.retain(|&bits| bits != 0);
        other.sort_unstable();
        other.dedup();
        other.extend(unique);
        Self {
            rows,
            ascii: ascii.into_boxed_slice(),
            other: other.into_boxed_slice(),
        }
    }

    fn has(&self, pair: u32) -> bool {
        let (a, b) = (pair >> 16, pair & 0xffff);
        if !self.ascii.is_empty() && (33..128).contains(&a) && (33..128).contains(&b) {
            let row = 1u128 << a;
            self.rows & row != 0
                && self.ascii[(self.rows & (row - 1)).count_ones() as usize] & (1u128 << b) != 0
        } else {
            self.other.binary_search(&pair).is_ok()
        }
    }
}

pub struct Doc {
    // Sorted unique terms share one allocation. Keep the exact bytes so
    // even adversarial words cannot collide with another term's score.
    words: Box<[u8]>,
    offsets: Box<[(u32, u32)]>, // exclusive end, frequency
    len: usize,
    grams: Grams,
}

impl Doc {
    fn new(text: String, cjk: Vec<String>) -> Result<Self> {
        let grams = Grams::new(&text);
        let mut bytes = text.into_bytes();
        let mut len = 0;
        let mut words = Vec::new();
        let mut offsets: Vec<(u32, u32)> = Vec::new();
        let mut emit = |word: &[u8], count: u32| -> Result<()> {
            words.extend_from_slice(word);
            let end =
                u32::try_from(words.len()).map_err(|_| Error::from_reason("Document too large"))?;
            offsets.push((end, count));
            len += count as usize;
            Ok(())
        };
        if bytes.len() > LARGE_TEXT {
            // Keep one counter per distinct term, not a slice per occurrence.
            let mut counts = BTreeMap::new();
            latin_terms(&mut bytes, |term| *counts.entry(term).or_insert(0) += 1);
            for term in &cjk {
                *counts.entry(term.as_bytes()).or_insert(0) += 1;
            }
            for (term, count) in counts {
                emit(term, count)?;
            }
        } else {
            let mut terms = Vec::new();
            latin_terms(&mut bytes, |term| terms.push(term));
            terms.extend(cjk.iter().map(String::as_bytes));
            terms.sort_unstable();
            for group in terms.chunk_by(|a, b| a == b) {
                emit(group[0], group.len() as u32)?;
            }
        }
        Ok(Self {
            words: words.into_boxed_slice(),
            offsets: offsets.into_boxed_slice(),
            len,
            grams,
        })
    }

    fn frequency(&self, term: &[u8]) -> u32 {
        let mut lo = 0;
        let mut hi = self.offsets.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            let start = if mid == 0 { 0 } else { self.offsets[mid - 1].0 };
            let (end, count) = self.offsets[mid];
            match self.words[start as usize..end as usize].cmp(term) {
                std::cmp::Ordering::Equal => return count,
                std::cmp::Ordering::Less => lo = mid + 1,
                std::cmp::Ordering::Greater => hi = mid,
            }
        }
        0
    }
}

#[napi(object)]
pub struct Indexed {
    pub handle: External<Doc>,
    pub bytes: u32,
}

#[napi]
pub fn index_text(lower: String, cjk: Vec<String>) -> Result<Indexed> {
    let doc = Doc::new(lower, cjk)?;
    let bytes = size_of::<Doc>()
        + doc.words.len()
        + doc.offsets.len() * 8
        + doc.grams.ascii.len() * 16
        + doc.grams.other.len() * 4;
    Ok(Indexed {
        bytes: u32::try_from(bytes).map_err(|_| Error::from_reason("Index too large"))?,
        handle: External::new_with_size_hint(doc, bytes),
    })
}

#[napi(object)]
pub struct Ranking {
    pub mode: u32,
    pub minimum: f64,
    pub limit: u32,
}

// Large searches accumulate only query-term statistics between batches.
#[napi]
pub fn query_stats(
    docs: Vec<External<Doc>>,
    terms: Vec<String>,
    mut df: Uint32Array,
) -> Result<f64> {
    if df.len() != terms.len() {
        return Err(Error::from_reason("Invalid term counts"));
    }
    for (term, count) in terms.iter().zip(df.iter_mut()) {
        let hits = docs
            .iter()
            .filter(|doc| doc.frequency(term.as_bytes()) > 0)
            .count();
        *count = count.saturating_add(hits as u32);
    }
    Ok(docs.iter().map(|d| d.len as f64).sum())
}

#[napi(object)]
pub struct CorpusStats {
    pub df: Uint32Array,
    pub average: f64,
}

// JS supplies Math.log values so ties do not drift across system libm
// implementations. The two score vectors span the whole corpus.
#[napi]
pub fn score_batch(
    docs: Vec<External<Doc>>,
    terms: Vec<String>,
    grams: Uint32Array,
    idf: Float64Array,
    mut scores: Float64Array,
    start: u32,
    stats: Option<CorpusStats>,
) -> Result<()> {
    let n = scores.len() / 2;
    let start = start as usize;
    if start > n
        || docs.len() > n - start
        || idf.len() != n + 1
        || stats.as_ref().is_some_and(|s| s.df.len() != terms.len())
    {
        return Err(Error::from_reason("Invalid search vectors"));
    }
    let (bm, fuzzy) = scores.split_at_mut(n);
    let avg = stats.as_ref().map_or_else(
        || docs.iter().map(|d| d.len as f64).sum::<f64>() / n.max(1) as f64,
        |s| s.average,
    );
    let mut found = Vec::new();
    for (index, term) in terms.iter().enumerate() {
        found.clear();
        for (i, doc) in docs.iter().enumerate() {
            let f = doc.frequency(term.as_bytes());
            if f > 0 {
                found.push((i, f as f64));
            }
        }
        let df = stats.as_ref().map_or(found.len(), |s| s.df[index] as usize);
        let factor = idf
            .get(df)
            .ok_or_else(|| Error::from_reason("Invalid document frequency"))?;
        for &(i, f) in &found {
            bm[start + i] +=
                factor * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * docs[i].len as f64 / avg));
        }
    }
    if !grams.is_empty() {
        for (i, doc) in docs.iter().enumerate() {
            let hits = grams.iter().filter(|&&g| doc.grams.has(g)).count();
            fuzzy[start + i] = hits as f64 / grams.len() as f64;
        }
    }
    Ok(())
}

// 0 = hybrid, 1 = BM25, 2 = fuzzy. Normalize once across all batches.
#[napi]
pub fn rank(scores: Float64Array, weights: Float64Array, options: Ranking) -> Result<Vec<f64>> {
    let Ranking {
        mode,
        minimum,
        limit,
    } = options;
    let n = weights.len();
    if scores.len() != 2 * n || mode > 2 {
        return Err(Error::from_reason("Invalid ranking vectors"));
    }
    let (bm, fuzzy) = scores.split_at(n);
    let max_bm = bm.iter().copied().fold(1e-9, f64::max);
    let max_fuzzy = fuzzy.iter().copied().fold(1e-9, f64::max);
    let mut ranked = Vec::new();
    for i in 0..n {
        let score = weights[i]
            * match mode {
                1 => bm[i],
                2 => fuzzy[i],
                _ => 0.7 * (bm[i] / max_bm) + 0.3 * (fuzzy[i] / max_fuzzy),
            };
        if score >= minimum {
            ranked.push((i, score));
        }
    }
    let compare = |a: &(usize, f64), b: &(usize, f64)| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.0.cmp(&b.0))
    };
    let k = limit as usize;
    if ranked.len() > k {
        ranked.select_nth_unstable_by(k, compare);
        ranked.truncate(k);
    }
    ranked.sort_unstable_by(compare);
    Ok(ranked
        .into_iter()
        .flat_map(|(i, score)| [i as f64, score])
        .collect())
}
