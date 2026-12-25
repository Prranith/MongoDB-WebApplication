"""Java source of the TeaVM compatibility classes (Scanner, readers, writers, printf, System.exit)."""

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
