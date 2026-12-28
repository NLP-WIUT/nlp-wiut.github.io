// Web worker: runs Python in the browser with Pyodide. The page stops a program by ending this worker.
import { loadPyodide } from "./vendor/pyodide/pyodide.mjs";

const SETUP = `
import io, sys, time, traceback

class _Limit(Exception):
    pass

class _Out(io.RawIOBase):
    def __init__(self, limit):
        self.data, self.limit = bytearray(), limit
    def writable(self):
        return True
    def write(self, b):
        self.data += bytes(b)
        if len(self.data) > self.limit:
            raise _Limit("too much output")
        return len(b)

def _run(code, text):
    raw_out, raw_err = _Out(1000000), _Out(100000)
    saved = sys.stdin, sys.stdout, sys.stderr
    sys.stdin = io.TextIOWrapper(io.BytesIO(text.encode()), encoding="utf-8")
    sys.stdout = io.TextIOWrapper(io.BufferedWriter(raw_out), encoding="utf-8", write_through=True)
    sys.stderr = io.TextIOWrapper(io.BufferedWriter(raw_err), encoding="utf-8", write_through=True)
    failed, start = "", time.perf_counter()
    try:
        exec(compile(code, "main.py", "exec"), {"__name__": "__main__", "__builtins__": __builtins__})
    except SystemExit as e:
        if e.code not in (None, 0):
            failed = f"The program ended with exit code {e.code}."
    except _Limit:
        failed = "The program printed too much output and was stopped."
    except BaseException as e:
        # Drop this wrapper's own frame, so students see the traceback of their program only.
        tb = e.__traceback__.tb_next if not isinstance(e, SyntaxError) else None
        failed = "".join(traceback.format_exception(type(e), e, tb, limit=-20))
    seconds = time.perf_counter() - start
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except Exception:
            pass
    sys.stdin, sys.stdout, sys.stderr = saved
    return [raw_out.data[:raw_out.limit].decode("utf-8", "replace"),
            raw_err.data[:raw_err.limit].decode("utf-8", "replace") + failed, bool(failed), seconds]
`;

const ready = (async () => {
  const py = await loadPyodide();
  py.runPython(SETUP);
  return py.globals.get("_run");
})();
ready.then(() => postMessage({ type: "ready" }), (err) => postMessage({ type: "broken", message: String(err) }));

onmessage = async ({ data }) => {
  const run = await ready;
  try {
    const result = run(data.code, data.input);
    const [stdout, stderr, failed, seconds] = result.toJs();
    result.destroy();
    postMessage({ type: "done", stdout, stderr, failed, seconds });
  } catch (err) {
    // The interpreter itself gave up, for example out of memory; the page starts a new one.
    postMessage({ type: "crashed", message: String(err).slice(-2000) });
  }
};
