//! FFI bindings and safe wrapper for Blood's native static library (`build/libblatex.a`).
//!
//! Expected final ABI (matching `src/lib.blood` and `build/blatex.h` with signed return):
//!   int32_t blatex_render(const uint8_t *src_ptr, size_t src_len,
//!                         uint32_t mode, uint8_t *dst_ptr, size_t dst_len);
//!   - mode 0 = inline math, 1 = display math, 2 = article document
//!   - ret > 0: required output byte length (retry with larger buffer if ret > dst_len)
//!   - ret < 0: render/parse error at byte offset `-(ret + 1)`, NUL-terminated message in dst
//!   - ret == 0: runtime trap (inspect `blood_last_trap_code()` and `blood_last_trap_msg()`)

use std::fmt;
use std::marker::PhantomData;

#[cfg(feature = "blood")]
use std::ffi::{CStr, c_char};

#[cfg(feature = "blood")]
unsafe extern "C" {
    fn blatex_render(
        src_ptr: *const u8,
        src_len: usize,
        mode: u32,
        dst_ptr: *mut u8,
        dst_len: usize,
    ) -> i32;
    fn blood_thread_enter() -> i32;
    fn blood_thread_leave();
    fn blood_last_trap_code() -> i32;
    fn blood_last_trap_msg() -> *const c_char;
}

#[derive(Debug, Clone)]
#[cfg_attr(not(feature = "blood"), allow(dead_code))]
pub enum BloodError {
    #[cfg(not(feature = "blood"))]
    NotCompiled,
    ThreadInit(i32),
    Trap { code: i32, msg: String },
    Render { offset: usize, msg: String },
    BufferTooLarge(usize),
    InconsistentLength { first: usize, second: usize },
}

impl fmt::Display for BloodError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            #[cfg(not(feature = "blood"))]
            BloodError::NotCompiled => write!(
                f,
                "binary was built without the `blood` feature (rebuild with default features)"
            ),
            BloodError::ThreadInit(rc) => write!(f, "blood_thread_enter() returned {rc}"),
            BloodError::Trap { code, msg } => {
                write!(f, "Blood runtime trap (code={code}): {msg}")
            }
            BloodError::Render { offset, msg } => {
                write!(f, "Blood render error at byte offset {offset}: {msg}")
            }
            BloodError::BufferTooLarge(n) => {
                write!(f, "Blood requested output buffer larger than 64 MiB ({n} bytes)")
            }
            BloodError::InconsistentLength { first, second } => write!(
                f,
                "Blood returned inconsistent lengths across resize retry ({first} then {second})"
            ),
        }
    }
}

#[derive(Debug, Clone)]
pub struct BloodProbeReport {
    pub healthy: bool,
    pub is_stub: bool,
    pub trap_code: i32,
    pub frac_output_preview: String,
    pub sup_output_preview: String,
    pub detail: String,
}

#[cfg(feature = "blood")]
struct BloodThreadGuard(PhantomData<*const ()>);

#[cfg(feature = "blood")]
impl BloodThreadGuard {
    fn enter() -> Result<Self, BloodError> {
        // SAFETY: Registers the calling foreign thread's Blood exit hook.
        let rc = unsafe { blood_thread_enter() };
        if rc != 0 {
            return Err(BloodError::ThreadInit(rc));
        }
        Ok(Self(PhantomData))
    }
}

#[cfg(feature = "blood")]
impl Drop for BloodThreadGuard {
    fn drop(&mut self) {
        // SAFETY: Paired with `blood_thread_enter` on the same thread.
        unsafe { blood_thread_leave() };
    }
}

pub struct BloodRenderer {
    #[cfg(feature = "blood")]
    _thread: BloodThreadGuard,
    _not_send_sync: PhantomData<*const ()>,
    dst: Vec<u8>,
    resize_count: u64,
}

#[cfg(feature = "blood")]
const MAX_BUFFER_BYTES: usize = 64 * 1024 * 1024;

impl BloodRenderer {
    pub fn new(initial_cap: usize) -> Result<Self, BloodError> {
        #[cfg(feature = "blood")]
        {
            let _thread = BloodThreadGuard::enter()?;
            Ok(Self {
                _thread,
                _not_send_sync: PhantomData,
                dst: vec![0u8; initial_cap.max(4096)],
                resize_count: 0,
            })
        }
        #[cfg(not(feature = "blood"))]
        {
            let _ = initial_cap;
            Err(BloodError::NotCompiled)
        }
    }

    pub fn buffer_capacity(&self) -> usize {
        self.dst.len()
    }

    pub fn resize_count(&self) -> u64 {
        self.resize_count
    }

    pub fn last_trap(&self) -> (i32, String) {
        #[cfg(feature = "blood")]
        {
            // SAFETY: Thread-local query functions exposed by Blood's embedding runtime.
            let code = unsafe { blood_last_trap_code() };
            let ptr = unsafe { blood_last_trap_msg() };
            let msg = if ptr.is_null() {
                String::new()
            } else {
                // SAFETY: Non-null NUL-terminated C string from Blood runtime.
                unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned()
            };
            (code, msg)
        }
        #[cfg(not(feature = "blood"))]
        {
            (0, String::new())
        }
    }

    pub fn check_no_trap(&self) -> Result<(), BloodError> {
        let (code, msg) = self.last_trap();
        if code != 0 {
            return Err(BloodError::Trap { code, msg });
        }
        Ok(())
    }

    /// Render `src` into the reusable scratch buffer, resizing automatically if needed.
    #[inline]
    pub fn render(&mut self, src: &[u8], mode: u32) -> Result<&[u8], BloodError> {
        #[cfg(feature = "blood")]
        {
            // SAFETY: `src` and `self.dst` are disjoint slices; `self.dst` is non-empty and
            // exclusively borrowed for the duration of the FFI call.
            let ret = unsafe {
                blatex_render(
                    src.as_ptr(),
                    src.len(),
                    mode,
                    self.dst.as_mut_ptr(),
                    self.dst.len(),
                )
            };
            if ret > 0 {
                let needed = ret as usize;
                if needed <= self.dst.len() {
                    return Ok(&self.dst[..needed]);
                }
                return self.render_after_grow(src, mode, needed);
            }
            Err(self.decode_non_positive(ret))
        }
        #[cfg(not(feature = "blood"))]
        {
            let _ = (src, mode);
            Err(BloodError::NotCompiled)
        }
    }

    #[cfg(feature = "blood")]
    #[cold]
    fn render_after_grow(&mut self, src: &[u8], mode: u32, needed: usize) -> Result<&[u8], BloodError> {
        if needed > MAX_BUFFER_BYTES {
            return Err(BloodError::BufferTooLarge(needed));
        }
        let new_len = needed.checked_next_power_of_two().unwrap_or(needed).min(MAX_BUFFER_BYTES);
        self.dst.resize(new_len, 0);
        self.resize_count += 1;

        let ret2 = unsafe {
            blatex_render(
                src.as_ptr(),
                src.len(),
                mode,
                self.dst.as_mut_ptr(),
                self.dst.len(),
            )
        };
        if ret2 <= 0 {
            return Err(self.decode_non_positive(ret2));
        }
        let n2 = ret2 as usize;
        if n2 != needed || n2 > self.dst.len() {
            return Err(BloodError::InconsistentLength {
                first: needed,
                second: n2,
            });
        }
        Ok(&self.dst[..n2])
    }

    #[cfg(feature = "blood")]
    #[cold]
    fn decode_non_positive(&self, ret: i32) -> BloodError {
        if ret == 0 {
            let (code, msg) = self.last_trap();
            BloodError::Trap {
                code,
                msg: if msg.is_empty() {
                    "blatex_render returned 0 (trap sentinel)".into()
                } else {
                    msg
                },
            }
        } else {
            let offset = (-(ret as i64) - 1) as usize;
            let nul = self
                .dst
                .iter()
                .position(|&b| b == 0)
                .unwrap_or(self.dst.len());
            let msg = String::from_utf8_lossy(&self.dst[..nul]).into_owned();
            BloodError::Render { offset, msg }
        }
    }

    /// Probe `blatex_render` with two small formulas to detect traps or stub libraries
    /// before running any benchmark.
    pub fn probe_health(&mut self) -> Result<BloodProbeReport, BloodError> {
        let frac_out = self.render(br"\frac{a}{b}", 1)?.to_vec();
        let (trap1, msg1) = self.last_trap();
        if trap1 != 0 {
            return Err(BloodError::Trap {
                code: trap1,
                msg: msg1,
            });
        }
        let frac_str = String::from_utf8_lossy(&frac_out).into_owned();

        let sup_out = self.render(b"x^2", 0)?.to_vec();
        let (trap2, msg2) = self.last_trap();
        if trap2 != 0 {
            return Err(BloodError::Trap {
                code: trap2,
                msg: msg2,
            });
        }
        let sup_str = String::from_utf8_lossy(&sup_out).into_owned();

        let frac_preview = preview(&frac_str, 160);
        let sup_preview = preview(&sup_str, 160);

        let has_mfrac = frac_str.contains("<mfrac");
        let has_block = frac_str.contains(r#"display="block""#);
        let has_msup = sup_str.contains("<msup");
        let inline_has_block = sup_str.contains(r#"display="block""#);

        let mut problems = Vec::new();
        if !has_mfrac {
            problems.push("display \\frac{a}{b} output lacks <mfrac>");
        }
        if !has_block {
            problems.push("display \\frac{a}{b} output lacks display=\"block\"");
        }
        if !has_msup {
            problems.push("inline x^2 output lacks <msup>");
        }
        if inline_has_block {
            problems.push("inline x^2 unexpectedly has display=\"block\"");
        }

        if !problems.is_empty() {
            let detail = format!(
                "{}; probe(\\frac{{a}}{{b}}, mode=1)={:?}, probe(x^2, mode=0)={:?}. \
                 `build/libblatex.a` appears to be a stub or outdated build. \
                 Rebuild it with `sh scripts/build.sh native` and re-run.",
                problems.join("; "),
                frac_preview,
                sup_preview
            );
            return Ok(BloodProbeReport {
                healthy: false,
                is_stub: true,
                trap_code: 0,
                frac_output_preview: frac_preview,
                sup_output_preview: sup_preview,
                detail,
            });
        }

        Ok(BloodProbeReport {
            healthy: true,
            is_stub: false,
            trap_code: 0,
            frac_output_preview: frac_preview,
            sup_output_preview: sup_preview,
            detail: "OK: real MathML output verified for inline and display probes".into(),
        })
    }
}

fn preview(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        s.to_string()
    } else {
        let mut end = max_bytes;
        while end > 0 && !s.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}...", &s[..end])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    trait FallbackSend {
        const IS_SEND: bool = false;
    }
    struct CheckSend<T: ?Sized>(PhantomData<T>);
    impl<T: ?Sized> FallbackSend for CheckSend<T> {}
    #[allow(dead_code)]
    impl<T: Send + ?Sized> CheckSend<T> {
        const IS_SEND: bool = true;
    }

    trait FallbackSync {
        const IS_SYNC: bool = false;
    }
    struct CheckSync<T: ?Sized>(PhantomData<T>);
    impl<T: ?Sized> FallbackSync for CheckSync<T> {}
    #[allow(dead_code)]
    impl<T: Sync + ?Sized> CheckSync<T> {
        const IS_SYNC: bool = true;
    }

    #[test]
    fn blood_renderer_is_not_send_or_sync() {
        assert!(CheckSend::<u32>::IS_SEND);
        assert!(CheckSync::<u32>::IS_SYNC);
        assert!(!CheckSend::<BloodRenderer>::IS_SEND);
        assert!(!CheckSync::<BloodRenderer>::IS_SYNC);
        #[cfg(feature = "blood")]
        {
            assert!(!CheckSend::<BloodThreadGuard>::IS_SEND);
            assert!(!CheckSync::<BloodThreadGuard>::IS_SYNC);
        }
    }
}
