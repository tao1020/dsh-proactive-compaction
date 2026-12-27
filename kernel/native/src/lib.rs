mod history;
mod search;

use napi::{JsString, Result};
use napi_derive::napi;

#[napi]
pub fn api_version() -> u32 {
    2
}

// Preserve JS code units, including lone surrogates. napi-rs includes a
// trailing terminator in JsStringUtf16; embedded zeroes are ordinary text.
#[napi]
pub fn count_tokens(text: JsString) -> Result<u32> {
    let utf16 = text.into_utf16()?;
    let units = utf16.as_slice();
    let units = &units[..units.len().saturating_sub(1)];
    let cjk = units
        .iter()
        .filter(|&&c| matches!(c, 0x4e00..=0x9fff | 0x3040..=0x30ff | 0xac00..=0xd7af))
        .count();
    Ok((cjk + (units.len() - cjk).div_ceil(4)) as u32)
}
