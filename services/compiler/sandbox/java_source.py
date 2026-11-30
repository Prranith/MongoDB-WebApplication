"""Source preparation for the in-function Java runtime (TeaVM javac -> Wasm GC).

TeaVM's class library has no working console-input classes, no
``System.exit`` and no ``java.util.Formatter``. Instead of rejecting the most
common exam programs, a small set of compatible classes is compiled next to
the submission and the identifiers that refer to the missing classes are
rewritten token-by-token (string literals and comments are never touched,
and line numbers are preserved so diagnostics still point at the user's
code). Anything else the class library lacks is reported as a fallback.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Optional

LAUNCHER = "CodeLeafLauncher"
# Printed by the launcher on stderr and stripped by the worker. TeaVM's Wasm
# generator crashes on control characters in string constants, so the
# markers are printable; the launcher always writes the real marker last
# and the worker reads the last occurrence, so program output cannot forge it.
EXIT_MARKER = "#<codeleaf:exit>"
UNSUPPORTED_MARKER = "#<codeleaf:unsupported>"

# Class names that are replaced by CodeLeaf compatibility classes.
_CLASS_REWRITES = {
    "Scanner": "CodeLeafScanner",
    "BufferedReader": "CodeLeafBufferedReader",
    "InputStreamReader": "CodeLeafInputStreamReader",
    "PrintWriter": "CodeLeafPrintWriter",
    "BufferedWriter": "CodeLeafBufferedWriter",
    "OutputStreamWriter": "CodeLeafOutputStreamWriter",
}
_REWRITE_PACKAGES = {("java", "util"), ("java", "io")}

_FORBIDDEN = re.compile(
    r"teavm|\bJSBody\b|\bJSObject\b|\bJSFunctor\b|\bJSExport\b|\bJSByRef\b|@\s*Import\b|\bnative\b",
    re.IGNORECASE,
)
_UNICODE_ESCAPE = re.compile(r"\\u+([0-9a-fA-F]{4})")

_TOKEN = re.compile(
    r"""
    (?P<ws>\s+)
  | (?P<lcomment>//[^\n]*)
  | (?P<bcomment>/\*.*?(?:\*/|\Z))
  | (?P<textblock>\"\"\".*?(?:(?<!\\)\"\"\"|\Z))
  | (?P<string>"(?:\\.|[^"\\\n])*"?)
  | (?P<char>'(?:\\.|[^'\\\n])*'?)
  | (?P<ident>[A-Za-z_$][A-Za-z0-9_$]*)
  | (?P<number>\d[\w.]*)
  | (?P<op>.)
    """,
    re.DOTALL | re.VERBOSE,
)


@dataclass
class PreparedJava:
    files: dict = field(default_factory=dict)  # file name -> source
    entry_class: str = ""
    main_file: str = ""
    fallback_reason: Optional[str] = None


def decode_unicode_escapes(source: str) -> str:
    return _UNICODE_ESCAPE.sub(lambda m: chr(int(m.group(1), 16)), source)


def _tokens(source: str):
    for match in _TOKEN.finditer(source):
        yield match.lastgroup, match.group()


def rewrite(source: str) -> tuple[str, set]:
    """Rewrite compatibility identifiers; return (source, shims used)."""
    tokens = list(_tokens(source))
    significant = [i for i, (kind, _) in enumerate(tokens) if kind not in {"ws", "lcomment", "bcomment"}]
    text = [value for _, value in tokens]
    used: set = set()

    def sig(pos):
        return tokens[significant[pos]] if 0 <= pos < len(significant) else (None, None)

    def blank(index):
        # Keep newlines so line numbers in diagnostics stay correct.
        text[index] = "\n" * text[index].count("\n")

    position = 0
    while position < len(significant):
        index = significant[position]
        kind, value = tokens[index]

        # import java.util.Scanner;  ->  (removed, line kept)
        if kind == "ident" and value == "import":
            end = position
            parts = []
            while end + 1 < len(significant) and sig(end + 1)[1] != ";":
                end += 1
                parts.append(sig(end)[1])
            dotted = "".join(parts)
            for name in _CLASS_REWRITES:
                if dotted in {f"java.util.{name}", f"java.io.{name}"}:
                    for k in range(position, min(end + 2, len(significant))):
                        blank(significant[k])
                    used.add(_CLASS_REWRITES[name])
                    break
            position = end + 2
            continue

        if kind == "ident":
            # Fully qualified java.util.Scanner / java.io.BufferedReader.
            if value == "java" and sig(position + 1)[1] == "." and sig(position + 3)[1] == "." \
                    and ("java", sig(position + 2)[1]) in _REWRITE_PACKAGES and sig(position + 4)[1] in _CLASS_REWRITES:
                target = _CLASS_REWRITES[sig(position + 4)[1]]
                for k in range(position, position + 4):
                    blank(significant[k])
                text[significant[position + 4]] = target
                used.add(target)
                position += 5
                continue
            previous = sig(position - 1)[1]
            if value in _CLASS_REWRITES and previous != ".":
                text[index] = _CLASS_REWRITES[value]
                used.add(_CLASS_REWRITES[value])
            elif value == "System" and previous != "." and sig(position + 1)[1] == ".":
                member = sig(position + 2)[1]
                if member == "exit" and sig(position + 3)[1] == "(":
                    text[index] = "CodeLeafSystem"
                    used.add("CodeLeafSystem")
                elif member in {"out", "err"} and sig(position + 3)[1] == "." \
                        and sig(position + 4)[1] in {"printf", "format"} and sig(position + 5)[1] == "(":
                    # System.out.printf(  ->  CodeLeafFormat.printf(
                    text[index] = "CodeLeafFormat"
                    blank(significant[position + 1])
                    text[significant[position + 2]] = ""
                    text[significant[position + 3]] = "."
                    text[significant[position + 4]] = "printf" if member == "out" else "eprintf"
                    used.add("CodeLeafFormat")
                    position += 5
                    continue
            elif value == "String" and previous != "." and sig(position + 1)[1] == "." \
                    and sig(position + 2)[1] == "format" and sig(position + 3)[1] == "(":
                text[index] = "CodeLeafFormat"
                used.add("CodeLeafFormat")
        position += 1
    return "".join(text), used


def _public_type(source: str) -> Optional[str]:
    match = re.search(
        r"\bpublic\s+(?:(?:abstract|final|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_$][A-Za-z0-9_$]*)",
        re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.DOTALL),
    )
    return match.group(1) if match else None


def prepare(code: str, entry_class: str) -> PreparedJava:
    source = str(code or "")
    decoded = decode_unicode_escapes(source)
    # Check code tokens only: literals and comments cannot hide an annotation
    # from the scan, and a word inside a string does not cause a fallback.
    code_only = "".join(
        " " if kind in {"lcomment", "bcomment", "string", "char", "textblock"} else value
        for kind, value in _tokens(decoded)
    )
    if _FORBIDDEN.search(code_only):
        return PreparedJava(fallback_reason="the program uses native or TeaVM interop APIs")
    if re.search(r"^\s*package\s+[\w.]+\s*;", decoded, re.MULTILINE):
        return PreparedJava(fallback_reason="the program declares a Java package")
    if not entry_class:
        return PreparedJava(fallback_reason="no runnable Java class was found")
    if "\\u" in source:
        # javac decodes these before tokenizing; the rewriter does not, so let
        # the external JVM handle the rare program that uses them.
        return PreparedJava(fallback_reason="the program uses Unicode escape sequences")

    rewritten, _used = rewrite(source)
    main_file = f"{_public_type(source) or entry_class}.java"
    if main_file in {f"{name}.java" for name in SHIMS} or main_file == f"{LAUNCHER}.java":
        return PreparedJava(fallback_reason="the program declares a class name reserved by the runtime")
    files = {main_file: rewritten}
    # The compatibility classes reference each other, so all of them are
    # compiled; unused ones add only a few milliseconds.
    for name in sorted(SHIMS):
        files[f"{name}.java"] = SHIMS[name]
    files[f"{LAUNCHER}.java"] = _launcher(entry_class)
    return PreparedJava(files=files, entry_class=entry_class, main_file=main_file)


def _launcher(entry_class: str) -> str:
    return (
        f"public class {LAUNCHER} {{\n"
        "  public static void main(String[] args) {\n"
        "    CodeLeafStdin.reset(args.length > 0 ? args[0] : \"\");\n"
        "    int code = 0;\n"
        "    try {\n"
        f"      {entry_class}.main(new String[0]);\n"
        "    } catch (CodeLeafSystem.Exit exit) {\n"
        "      code = exit.status;\n"
        "    } catch (CodeLeafUnsupported unsupported) {\n"
        f"      System.err.print(\"\\n{_java_escape(UNSUPPORTED_MARKER)}\" + unsupported.feature + \"\\n\");\n"
        "      code = 1;\n"
        "    } catch (Throwable error) {\n"
        "      System.err.println(\"Exception in thread \\\"main\\\" \" + String.valueOf(error));\n"
        "      code = 1;\n"
        "    }\n"
        "    CodeLeafPrintWriter.flushAll();\n"
        f"    System.err.print(\"\\n{_java_escape(EXIT_MARKER)}\" + code + \"\\n\");\n"
        "  }\n"
        "}\n"
    )


def _java_escape(text: str) -> str:
    return "".join(f"\\u{ord(ch):04x}" if ord(ch) < 32 else ch for ch in text)


SHIMS = {
    "CodeLeafStdin": r"""
final class CodeLeafStdin {
  static String data = "";
  static int pos = 0;
  static void reset(String value) { data = value == null ? "" : value; pos = 0; }
  static int peek() { return pos < data.length() ? data.charAt(pos) : -1; }
  static int read() { return pos < data.length() ? data.charAt(pos++) : -1; }
}
""",
    "CodeLeafUnsupported": r"""
final class CodeLeafUnsupported extends RuntimeException {
  final String feature;
  CodeLeafUnsupported(String feature) { this.feature = feature; }
}
""",
    "CodeLeafSystem": r"""
final class CodeLeafSystem {
  static final class Exit extends Error {
    final int status;
    Exit(int status) { this.status = status; }
  }
  static void exit(int status) { CodeLeafPrintWriter.flushAll(); throw new Exit(status); }
}
""",
    "CodeLeafScanner": r"""
public final class CodeLeafScanner implements java.io.Closeable {
  private final String text;
  private int position;
  public CodeLeafScanner(java.io.InputStream in) { this.text = null; }
  public CodeLeafScanner(java.io.InputStream in, String charset) { this.text = null; }
  public CodeLeafScanner(CodeLeafInputStreamReader in) { this.text = null; }
  public CodeLeafScanner(CodeLeafBufferedReader in) { this.text = null; }
  public CodeLeafScanner(String text) { this.text = text == null ? "" : text; }
  private int peek() { if (text == null) return CodeLeafStdin.peek(); return position < text.length() ? text.charAt(position) : -1; }
  private int read() { if (text == null) return CodeLeafStdin.read(); return position < text.length() ? text.charAt(position++) : -1; }
  private int mark() { return text == null ? CodeLeafStdin.pos : position; }
  private void reset(int mark) { if (text == null) CodeLeafStdin.pos = mark; else position = mark; }
  private static boolean space(int ch) { return ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t' || ch == '\f' || ch == 11; }
  private void skipSpace() { while (peek() != -1 && space(peek())) read(); }
  public boolean hasNext() { int saved = mark(); skipSpace(); boolean result = peek() != -1; reset(saved); return result; }
  public String next() {
    skipSpace();
    if (peek() == -1) throw new java.util.NoSuchElementException();
    StringBuilder value = new StringBuilder();
    while (peek() != -1 && !space(peek())) value.append((char) read());
    return value.toString();
  }
  public boolean hasNextLine() { return peek() != -1; }
  public String nextLine() {
    if (peek() == -1) throw new java.util.NoSuchElementException("No line found");
    StringBuilder value = new StringBuilder();
    int ch;
    while ((ch = read()) != -1 && ch != '\n') { if (ch != '\r') value.append((char) ch); }
    return value.toString();
  }
  private boolean probe(int kind) {
    int saved = mark();
    try { skipSpace(); if (peek() == -1) return false; String token = next(); parse(token, kind); return true; }
    catch (RuntimeException error) { return false; }
    finally { reset(saved); }
  }
  private static double parse(String token, int kind) {
    if (kind == 0) return Integer.parseInt(token);
    if (kind == 1) return Long.parseLong(token);
    return Double.parseDouble(token);
  }
  public boolean hasNextInt() { return probe(0); }
  public boolean hasNextLong() { return probe(1); }
  public boolean hasNextDouble() { return probe(2); }
  public int nextInt() { return Integer.parseInt(next()); }
  public int nextInt(int radix) { return Integer.parseInt(next(), radix); }
  public long nextLong() { return Long.parseLong(next()); }
  public short nextShort() { return Short.parseShort(next()); }
  public byte nextByte() { return Byte.parseByte(next()); }
  public double nextDouble() { return Double.parseDouble(next()); }
  public float nextFloat() { return Float.parseFloat(next()); }
  public boolean nextBoolean() {
    String token = next();
    if (token.equalsIgnoreCase("true")) return true;
    if (token.equalsIgnoreCase("false")) return false;
    throw new java.util.NoSuchElementException(token);
  }
  public void close() { }
}
""",
    "CodeLeafInputStreamReader": r"""
public class CodeLeafInputStreamReader implements java.io.Closeable {
  public CodeLeafInputStreamReader(java.io.InputStream in) { }
  public CodeLeafInputStreamReader(java.io.InputStream in, String charset) { }
  public int read() throws java.io.IOException { return CodeLeafStdin.read(); }
  public boolean ready() throws java.io.IOException { return CodeLeafStdin.peek() != -1; }
  public void close() { }
}
""",
    "CodeLeafBufferedReader": r"""
public class CodeLeafBufferedReader implements java.io.Closeable {
  public CodeLeafBufferedReader(CodeLeafInputStreamReader in) { }
  public CodeLeafBufferedReader(CodeLeafInputStreamReader in, int size) { }
  public String readLine() throws java.io.IOException {
    if (CodeLeafStdin.peek() == -1) return null;
    StringBuilder value = new StringBuilder();
    int ch;
    while ((ch = CodeLeafStdin.read()) != -1 && ch != '\n') { if (ch != '\r') value.append((char) ch); }
    return value.toString();
  }
  public int read() throws java.io.IOException { return CodeLeafStdin.read(); }
  public boolean ready() throws java.io.IOException { return CodeLeafStdin.peek() != -1; }
  public java.util.stream.Stream<String> lines() {
    java.util.List<String> all = new java.util.ArrayList<>();
    try { String line; while ((line = readLine()) != null) all.add(line); } catch (java.io.IOException ignored) { }
    return all.stream();
  }
  public void close() { }
}
""",
    "CodeLeafOutputStreamWriter": r"""
public class CodeLeafOutputStreamWriter {
  final java.io.PrintStream target;
  public CodeLeafOutputStreamWriter(java.io.PrintStream out) { this.target = out; }
  public CodeLeafOutputStreamWriter(java.io.PrintStream out, String charset) { this.target = out; }
}
""",
    "CodeLeafBufferedWriter": r"""
public class CodeLeafBufferedWriter implements java.io.Closeable, java.io.Flushable {
  private final CodeLeafPrintWriter writer;
  public CodeLeafBufferedWriter(CodeLeafOutputStreamWriter out) { this.writer = new CodeLeafPrintWriter(out.target); }
  public CodeLeafBufferedWriter(CodeLeafOutputStreamWriter out, int size) { this(out); }
  public void write(String text) throws java.io.IOException { writer.print(text); }
  public void write(int ch) throws java.io.IOException { writer.print((char) ch); }
  public void write(char[] chars) throws java.io.IOException { writer.print(chars); }
  public void write(String text, int offset, int length) throws java.io.IOException { writer.print(text.substring(offset, offset + length)); }
  public void newLine() throws java.io.IOException { writer.println(); }
  public CodeLeafBufferedWriter append(CharSequence text) throws java.io.IOException { writer.print(String.valueOf(text)); return this; }
  public CodeLeafBufferedWriter append(char ch) throws java.io.IOException { writer.print(ch); return this; }
  public void flush() throws java.io.IOException { writer.flush(); }
  public void close() throws java.io.IOException { writer.flush(); }
}
""",
    "CodeLeafPrintWriter": r"""
public class CodeLeafPrintWriter implements java.io.Closeable, java.io.Flushable {
  private static final java.util.List<CodeLeafPrintWriter> OPEN = new java.util.ArrayList<>();
  private final boolean error;
  private final boolean autoFlush;
  private final StringBuilder buffer = new StringBuilder();
  public CodeLeafPrintWriter(java.io.PrintStream out) { this(out, false); }
  public CodeLeafPrintWriter(java.io.PrintStream out, boolean autoFlush) { this.error = out == System.err; this.autoFlush = autoFlush; OPEN.add(this); }
  public CodeLeafPrintWriter(CodeLeafOutputStreamWriter out) { this(out.target, false); }
  public CodeLeafPrintWriter(CodeLeafOutputStreamWriter out, boolean autoFlush) { this(out.target, autoFlush); }
  public CodeLeafPrintWriter(CodeLeafBufferedWriter out) { this(System.out, false); }
  public CodeLeafPrintWriter(CodeLeafBufferedWriter out, boolean autoFlush) { this(System.out, autoFlush); }
  static void flushAll() { for (int i = 0; i < OPEN.size(); i++) OPEN.get(i).flush(); }
  private void emit(String text) { buffer.append(text); if (buffer.length() > 8192) flush(); }
  private void line() { buffer.append('\n'); if (autoFlush || buffer.length() > 8192) flush(); }
  public void print(String text) { emit(String.valueOf(text)); }
  public void print(Object value) { emit(String.valueOf(value)); }
  public void print(char[] value) { emit(new String(value)); }
  public void print(char value) { emit(String.valueOf(value)); }
  public void print(int value) { emit(String.valueOf(value)); }
  public void print(long value) { emit(String.valueOf(value)); }
  public void print(double value) { emit(String.valueOf(value)); }
  public void print(float value) { emit(String.valueOf(value)); }
  public void print(boolean value) { emit(String.valueOf(value)); }
  public void println() { line(); }
  public void println(String text) { emit(String.valueOf(text)); line(); }
  public void println(Object value) { emit(String.valueOf(value)); line(); }
  public void println(char[] value) { emit(new String(value)); line(); }
  public void println(char value) { emit(String.valueOf(value)); line(); }
  public void println(int value) { emit(String.valueOf(value)); line(); }
  public void println(long value) { emit(String.valueOf(value)); line(); }
  public void println(double value) { emit(String.valueOf(value)); line(); }
  public void println(float value) { emit(String.valueOf(value)); line(); }
  public void println(boolean value) { emit(String.valueOf(value)); line(); }
  public CodeLeafPrintWriter printf(String format, Object... args) { emit(CodeLeafFormat.format(format, args)); return this; }
  public CodeLeafPrintWriter format(String format, Object... args) { return printf(format, args); }
  public CodeLeafPrintWriter append(CharSequence text) { emit(String.valueOf(text)); return this; }
  public CodeLeafPrintWriter append(char ch) { emit(String.valueOf(ch)); return this; }
  public void write(String text) { emit(text); }
  public void write(int ch) { emit(String.valueOf((char) ch)); }
  public void flush() {
    if (buffer.length() == 0) return;
    if (error) System.err.print(buffer.toString()); else System.out.print(buffer.toString());
    buffer.setLength(0);
  }
  public void close() { flush(); }
}
""",
    "CodeLeafFormat": r"""
final class CodeLeafFormat {
  static void printf(String format, Object... args) { System.out.print(format(format, args)); }
  static void eprintf(String format, Object... args) { System.err.print(format(format, args)); }
  static void printf(java.util.Locale locale, String format, Object... args) { printf(format, args); }
  static void eprintf(java.util.Locale locale, String format, Object... args) { eprintf(format, args); }
  static String format(java.util.Locale locale, String format, Object... args) { return format(format, args); }

  static String format(String format, Object... args) {
    StringBuilder out = new StringBuilder();
    int next = 0;
    int i = 0;
    while (i < format.length()) {
      char ch = format.charAt(i++);
      if (ch != '%') { out.append(ch); continue; }
      if (i >= format.length()) throw new CodeLeafUnsupported("format: dangling %");
      String flags = "";
      while (i < format.length() && "-0+, #(".indexOf(format.charAt(i)) >= 0) flags += format.charAt(i++);
      int width = -1;
      while (i < format.length() && Character.isDigit(format.charAt(i))) { width = (width < 0 ? 0 : width * 10) + (format.charAt(i++) - '0'); }
      if (i < format.length() && format.charAt(i) == '$') throw new CodeLeafUnsupported("format: argument index");
      int precision = -1;
      if (i < format.length() && format.charAt(i) == '.') {
        i++; precision = 0;
        while (i < format.length() && Character.isDigit(format.charAt(i))) precision = precision * 10 + (format.charAt(i++) - '0');
      }
      if (i >= format.length()) throw new CodeLeafUnsupported("format: incomplete specifier");
      char conversion = format.charAt(i++);
      if (conversion == 'n') { out.append('\n'); continue; }
      if (conversion == '%') { out.append(pad("%", width, flags, false)); continue; }
      if (flags.indexOf('#') >= 0 || flags.indexOf('(') >= 0) throw new CodeLeafUnsupported("format: flag");
      if (next >= args.length) throw new CodeLeafUnsupported("format: missing argument");
      Object arg = args[next++];
      String text;
      boolean numeric = false;
      switch (conversion) {
        case 's': case 'S':
          text = String.valueOf(arg);
          if (precision >= 0 && text.length() > precision) text = text.substring(0, precision);
          if (conversion == 'S') text = text.toUpperCase();
          break;
        case 'b': case 'B':
          text = arg == null ? "false" : (arg instanceof Boolean ? arg.toString() : "true");
          if (conversion == 'B') text = text.toUpperCase();
          break;
        case 'c': case 'C':
          if (arg instanceof Character) text = String.valueOf(((Character) arg).charValue());
          else if (arg instanceof Integer) text = String.valueOf((char) ((Integer) arg).intValue());
          else throw new CodeLeafUnsupported("format: %c argument");
          if (conversion == 'C') text = text.toUpperCase();
          break;
        case 'd':
          text = integer(arg, flags); numeric = true; break;
        case 'x': case 'X': case 'o':
          if (arg instanceof Long) text = conversion == 'o' ? Long.toOctalString((Long) arg) : Long.toHexString((Long) arg);
          else if (arg instanceof Integer || arg instanceof Short || arg instanceof Byte) {
            int value = ((Number) arg).intValue();
            text = conversion == 'o' ? Integer.toOctalString(value) : Integer.toHexString(value);
          } else throw new CodeLeafUnsupported("format: %x argument");
          if (conversion == 'X') text = text.toUpperCase();
          numeric = true; break;
        case 'f':
          if (!(arg instanceof Double || arg instanceof Float)) throw new CodeLeafUnsupported("format: %f argument");
          text = fixed(((Number) arg).doubleValue(), precision < 0 ? 6 : precision, flags); numeric = true; break;
        default:
          throw new CodeLeafUnsupported("format: %" + conversion);
      }
      out.append(pad(text, width, flags, numeric));
    }
    return out.toString();
  }

  private static String integer(Object arg, String flags) {
    long value;
    if (arg instanceof Integer || arg instanceof Long || arg instanceof Short || arg instanceof Byte) value = ((Number) arg).longValue();
    else throw new CodeLeafUnsupported("format: %d argument");
    String digits = String.valueOf(Math.abs(value));
    if (value == Long.MIN_VALUE) digits = "9223372036854775808";
    if (flags.indexOf(',') >= 0) digits = group(digits);
    return sign(value < 0, flags) + digits;
  }

  private static String sign(boolean negative, String flags) {
    if (negative) return "-";
    if (flags.indexOf('+') >= 0) return "+";
    if (flags.indexOf(' ') >= 0) return " ";
    return "";
  }

  private static String group(String digits) {
    StringBuilder out = new StringBuilder();
    int lead = digits.length() % 3;
    for (int i = 0; i < digits.length(); i++) {
      if (i > 0 && (i - lead) % 3 == 0) out.append(',');
      out.append(digits.charAt(i));
    }
    return out.toString();
  }

  // Java's Formatter rounds the shortest decimal representation HALF_UP.
  private static String fixed(double value, int precision, String flags) {
    if (Double.isNaN(value)) return "NaN";
    if (Double.isInfinite(value)) return value > 0 ? sign(false, flags) + "Infinity" : "-Infinity";
    if (precision > 17) throw new CodeLeafUnsupported("format: precision");
    boolean negative = value < 0 || (value == 0.0 && 1.0 / value < 0);
    String repr = Double.toString(Math.abs(value));
    int exponent = 0;
    int e = repr.indexOf('E');
    if (e >= 0) { exponent = Integer.parseInt(repr.substring(e + 1)); repr = repr.substring(0, e); }
    int dot = repr.indexOf('.');
    String intPart = dot < 0 ? repr : repr.substring(0, dot);
    String fracPart = dot < 0 ? "" : repr.substring(dot + 1);
    String digits = intPart + fracPart;
    int point = intPart.length() + exponent;
    while (point <= 0) { digits = "0" + digits; point++; }
    while (digits.length() < point + precision + 1) digits = digits + "0";
    int keep = point + precision;
    char[] kept = digits.substring(0, keep).toCharArray();
    if (digits.charAt(keep) >= '5') {
      int k = kept.length - 1;
      while (k >= 0) {
        if (kept[k] == '9') { kept[k] = '0'; k--; }
        else { kept[k]++; break; }
      }
      if (k < 0) { kept = ("1" + new String(kept)).toCharArray(); point++; }
    }
    String all = new String(kept);
    String whole = all.substring(0, point);
    String frac = all.substring(point);
    int firstNonZero = 0;
    while (firstNonZero < whole.length() - 1 && whole.charAt(firstNonZero) == '0') firstNonZero++;
    whole = whole.substring(firstNonZero);
    if (whole.length() == 0) whole = "0";
    if (flags.indexOf(',') >= 0) whole = group(whole);
    boolean allZero = true;
    for (int i = 0; i < all.length(); i++) if (all.charAt(i) != '0') { allZero = false; break; }
    String result = whole + (precision > 0 ? "." + frac : "");
    return sign(negative && !allZero, flags) + result;
  }

  private static String pad(String text, int width, String flags, boolean numeric) {
    if (width <= text.length()) return text;
    StringBuilder padding = new StringBuilder();
    boolean zero = numeric && flags.indexOf('0') >= 0 && flags.indexOf('-') < 0;
    for (int i = text.length(); i < width; i++) padding.append(zero ? '0' : ' ');
    if (flags.indexOf('-') >= 0) return text + padding;
    if (zero && text.length() > 0 && (text.charAt(0) == '-' || text.charAt(0) == '+' || text.charAt(0) == ' ')) {
      return text.charAt(0) + padding.toString() + text.substring(1);
    }
    return padding + text;
  }
}
""",
}
