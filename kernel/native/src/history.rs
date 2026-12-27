//! Full-log projection. Only numeric identities and position vectors cross
//! the boundary, never message bodies, summaries or session state.
use napi::bindgen_prelude::{Uint32Array, Uint8Array};
use napi::{Error, Result};
use napi_derive::napi;

#[napi(object)]
pub struct HistoryPlan {
    pub covered: Uint8Array,
    pub anchors: Uint32Array,
    pub safe: Uint32Array,
}

// Each block occupies [effective count, direct count, ...effective, ...direct].
// Positions are one-based in the lookup table (0 means absent). Never size an
// allocation from an unchecked seq, count or tool index.
#[napi]
pub fn plan_history(
    ids: Uint32Array,
    blocks: Uint32Array,
    links: Uint32Array,
) -> Result<HistoryPlan> {
    let n = ids.len();
    let invalid = || Error::from_reason("Invalid history vectors");
    if links.len() != n || n > u32::MAX as usize - 1 {
        return Err(invalid());
    }
    let mut positions = vec![0u32; n * 4 + 1];
    for (i, &id) in ids.iter().enumerate() {
        let entry = positions.get_mut(id as usize).ok_or_else(invalid)?;
        if *entry == 0 {
            *entry = i as u32 + 1;
        }
    }
    let mut covered = vec![0u8; n];
    let mut anchors = Vec::new();
    let mut data: &[u32] = &blocks;
    while !data.is_empty() {
        let &[effective, direct, ref rest @ ..] = data else {
            return Err(invalid());
        };
        let (coverage, rest) = rest
            .split_at_checked(effective as usize)
            .ok_or_else(invalid)?;
        let (own, rest) = rest.split_at_checked(direct as usize).ok_or_else(invalid)?;
        data = rest;
        let mut anchor = u32::MAX;
        for &id in coverage {
            if let Some(&pos) = positions.get(id as usize).filter(|&&p| p != 0) {
                covered[pos as usize - 1] = 1;
                if own.is_empty() {
                    anchor = anchor.min(pos - 1);
                }
            }
        }
        for &id in own {
            if let Some(&pos) = positions.get(id as usize).filter(|&&p| p != 0) {
                anchor = anchor.min(pos - 1);
            }
        }
        anchors.push(anchor);
    }
    // Rewind to the start of an assistant burst, then advance to the end
    // of any crossing exchange. Compute the transitive closure backwards:
    // each jump is strictly forward, even for out-of-order/parallel calls.
    let mut safe = vec![0u32; n + 1];
    for (i, &link) in links.iter().enumerate() {
        if link as usize > n + 1 {
            return Err(invalid());
        }
        safe[i + 1] = safe[i].max(link.saturating_sub(1));
    }
    for i in (0..=n).rev() {
        let next = safe[i] as usize;
        safe[i] = if next > i { safe[next] } else { i as u32 };
    }
    for i in 1..n {
        if links[i] != 0 && links[i - 1] != 0 {
            safe[i] = safe[i - 1];
        }
    }
    Ok(HistoryPlan {
        covered: covered.into(),
        anchors: anchors.into(),
        safe: safe.into(),
    })
}

// For logs without a reasoning run, integrity reduces to the paired exchange
// rule. The caller proves the pairs are disjoint; no fixed-point loop needed.
#[napi]
pub fn split_pairs(pairs: Uint32Array, folded: Uint8Array) -> Result<Uint32Array> {
    let mut out = Vec::new();
    for pair in pairs.chunks(2) {
        let &[a, b] = pair else {
            return Err(Error::from_reason("Truncated pair"));
        };
        let (a, b) = (a as usize, b as usize);
        if a >= folded.len() || b >= folded.len() {
            return Err(Error::from_reason("Invalid tool pair"));
        }
        if folded[a] != folded[b] {
            out.extend_from_slice(pair);
        }
    }
    Ok(out.into())
}
