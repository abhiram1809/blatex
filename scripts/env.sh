# Optional project-local Blood and LLVM installations take precedence.
root=$(pwd)
if [ -x "$root/.tools/blood" ]; then export PATH="$root/.tools:$PATH"; fi
if [ -x "$root/.tools/llvm/usr/bin/clang" ]; then
    export PATH="$root/.tools/llvm/usr/bin:$PATH"
    export LD_LIBRARY_PATH="$root/.tools/llvm/usr/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
export BLOOD_JOBS=${BLOOD_JOBS:-2}
