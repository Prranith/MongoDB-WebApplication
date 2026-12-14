import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.FileObject;
import javax.tools.ForwardingJavaFileManager;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileManager;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.ToolProvider;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PrintStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.TimeZone;

/**
 * Warm Java compile-and-run server for CodeLeaf.
 *
 * One process handles one request at a time over a line protocol on
 * stdin/stdout (fields are Base64 so any text is safe):
 *
 *   request:  REQ / FILE name b64 / TIMEOUT ms / LIMIT bytes / STDIN b64 ... / END
 *   reply:    STAGE name / COMPILED main / DIAG kind line col file b64msg ... COMPILE_ERROR /
 *             CASE index exit flags b64out b64err ... / DONE recycle?
 *
 * Sources are compiled in memory with the real javac (no annotation
 * processing) and never written to disk. Each test case runs in a fresh
 * class loader so static state does not leak between cases, on a thread
 * with a large stack, with System.in/out/err redirected to buffers. A case
 * that exceeds its time limit is reported and the process halts; the parent
 * starts a new server for the remaining cases. System.exit from a program
 * ends the process; a shutdown hook reports that case's captured output and
 * the parent takes the exit status from the process.
 */
public final class CodeLeafJavaServer {
    private static final PrintStream PROTOCOL =
            new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
    private static final PrintStream REAL_ERR = System.err;
    private static final Base64.Encoder B64 = Base64.getEncoder();
    private static final Base64.Decoder UNB64 = Base64.getDecoder();
    private static final long STACK_BYTES = 256L << 20;

    private static volatile int currentCase = -1;
    private static volatile Capture currentOut;
    private static volatile Capture currentErr;

    public static void main(String[] args) throws Exception {
        if (args.length > 1 && args[0].equals("--live")) {
            // One program, attached to a live terminal: real stdin, unbuffered stdout.
            Runtime.getRuntime().halt(runLive(args[1]));
        }
        // The protocol owns the real stdout. Outside a running case, System.out
        // and System.err discard writes, so a thread a program left running
        // (for example after a time limit) can never corrupt the protocol.
        System.setOut(new PrintStream(OutputStream.nullOutputStream(), true, StandardCharsets.UTF_8));
        System.setErr(new PrintStream(OutputStream.nullOutputStream(), true, StandardCharsets.UTF_8));
        Runtime.getRuntime().addShutdownHook(new Thread(CodeLeafJavaServer::reportInterruptedCase));
        boolean warmupOnly = args.length > 0 && args[0].equals("--warmup-exit");
        warmUp();
        if (warmupOnly) {
            return;
        }
        PROTOCOL.println("READY");
        BufferedReader in = new BufferedReader(new InputStreamReader(new FileInputStreamHolder().stream, StandardCharsets.UTF_8));
        while (true) {
            Request request = Request.read(in);
            if (request == null) {
                return;
            }
            boolean recycle = handle(request);
            PROTOCOL.println(recycle ? "DONE recycle" : "DONE");
            if (recycle) {
                Runtime.getRuntime().halt(0);
            }
        }
    }

    /** Holder so the real stdin is captured before programs replace System.in. */
    private static final class FileInputStreamHolder {
        final InputStream stream = new java.io.FileInputStream(FileDescriptor.in);
    }

    private static void warmUp() {
        // Loads and JIT-warms javac so the first real request compiles fast.
        Map<String, String> files = new LinkedHashMap<>();
        files.put("Main.java", "import java.util.*;\npublic class Main { public static void main(String[] a) { "
                + "Scanner s = new Scanner(System.in); List<Integer> l = new ArrayList<>(); while (s.hasNextInt()) l.add(s.nextInt()); "
                + "Collections.sort(l); System.out.println(String.format(\"%d %s\", l.size(), l)); } }");
        try {
            for (int i = 0; i < 2; i++) {
                Compiled compiled = compile(files, new ArrayList<>());
                if (compiled != null) {
                    runCase(compiled, "3 1 2", 5000, 1 << 16, -1);
                }
            }
        } catch (Throwable ignored) {
            // Warm-up is best effort.
        }
    }

    private static boolean handle(Request request) {
        PROTOCOL.println("STAGE compile");
        List<Diagnostic<? extends JavaFileObject>> diagnostics = new ArrayList<>();
        Compiled compiled;
        try {
            compiled = compile(request.files, diagnostics);
        } catch (Throwable error) {
            PROTOCOL.println("DIAG ERROR 0 0 - " + b64("javac failed: " + error));
            PROTOCOL.println("COMPILE_ERROR");
            return true;
        }
        if (compiled == null) {
            for (Diagnostic<? extends JavaFileObject> d : diagnostics) {
                String file = d.getSource() == null ? "-" : new java.io.File(d.getSource().getName()).getName();
                PROTOCOL.println("DIAG " + d.getKind() + " " + Math.max(0, d.getLineNumber()) + " "
                        + Math.max(0, d.getColumnNumber()) + " " + (file.isEmpty() ? "-" : file) + " "
                        + b64(d.getMessage(Locale.ROOT)));
            }
            PROTOCOL.println("COMPILE_ERROR");
            return false;
        }
        if (compiled.mainClass == null) {
            PROTOCOL.println("DIAG ERROR 0 0 - " + b64("No class with a public static void main(String[] args) method was found."));
            PROTOCOL.println("COMPILE_ERROR");
            return false;
        }
        if (!request.trusted) {
            String violation = Verifier.check(compiled.classes);
            if (violation != null) {
                PROTOCOL.println("RESTRICTED " + b64(violation));
                return false;
            }
        }
        PROTOCOL.println("COMPILED " + compiled.mainClass);
        boolean recycle = false;
        for (int i = 0; i < request.stdins.size(); i++) {
            PROTOCOL.println("STAGE run " + i);
            recycle |= runCase(compiled, request.stdins.get(i), request.timeoutMillis, request.limit, i);
        }
        return recycle;
    }

    /** Marker on stderr: compiling is over and the program starts now. */
    static final String LIVE_RUNNING = "\u0001CODELEAF_RUNNING\u0001";

    private static int runLive(String path) {
        PrintStream err = new PrintStream(new FileOutputStream(FileDescriptor.err), true, StandardCharsets.UTF_8);
        Map<String, String> files = new LinkedHashMap<>();
        try {
            java.io.File file = new java.io.File(path);
            files.put(file.getName(), new String(java.nio.file.Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
        } catch (java.io.IOException failure) {
            err.println("Could not read the program: " + failure.getMessage());
            return 1;
        }
        List<Diagnostic<? extends JavaFileObject>> diagnostics = new ArrayList<>();
        Compiled compiled;
        try {
            compiled = compile(files, diagnostics);
        } catch (Throwable failure) {
            err.println("javac failed: " + failure);
            return 1;
        }
        if (compiled == null) {
            for (Diagnostic<? extends JavaFileObject> d : diagnostics) {
                String name = d.getSource() == null ? "" : new java.io.File(d.getSource().getName()).getName() + ":" + d.getLineNumber() + ": ";
                err.println(name + d.getKind().toString().toLowerCase(Locale.ROOT) + ": " + d.getMessage(Locale.ROOT));
            }
            return 1;
        }
        if (compiled.mainClass == null) {
            err.println("No class with a public static void main(String[] args) method was found.");
            return 1;
        }
        String violation = Verifier.check(compiled.classes);
        if (violation != null) {
            err.println("This program uses an API that is not allowed here: " + violation);
            return 1;
        }
        // Unbuffered under the PrintStream: a prompt printed with print() is
        // on the terminal before the program blocks reading the answer.
        PrintStream out = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
        int[] exit = {0};
        MemoryLoader loader = new MemoryLoader(compiled.classes);
        Thread runner = new Thread(null, () -> {
            try {
                Class<?> type = Class.forName(compiled.mainClass, true, loader);
                Method main = type.getDeclaredMethod("main", String[].class);
                main.setAccessible(true);
                main.invoke(null, (Object) new String[0]);
            } catch (InvocationTargetException failure) {
                exit[0] = 1;
                printUncaught(failure.getCause() == null ? failure : failure.getCause(), err);
            } catch (Throwable failure) {
                exit[0] = 1;
                printUncaught(failure, err);
            }
        }, "main", STACK_BYTES);
        runner.setContextClassLoader(loader);
        System.setIn(new java.io.FileInputStream(FileDescriptor.in));
        System.setOut(out);
        System.setErr(err);
        err.print(LIVE_RUNNING);
        err.flush();
        runner.start();
        try {
            runner.join();
        } catch (InterruptedException interrupted) {
            return 130;
        }
        out.flush();
        err.flush();
        return exit[0];
    }

    // ── Compilation ────────────────────────────────────────────────────

    private static final class Compiled {
        final Map<String, byte[]> classes;
        final String mainClass;

        Compiled(Map<String, byte[]> classes, String mainClass) {
            this.classes = classes;
            this.mainClass = mainClass;
        }
    }

    private static final class Source extends SimpleJavaFileObject {
        final String code;

        Source(String name, String code) {
            super(URI.create("string:///" + name), Kind.SOURCE);
            this.code = code;
        }

        @Override
        public CharSequence getCharContent(boolean ignoreEncodingErrors) {
            return code;
        }
    }

    private static final class ClassOutput extends SimpleJavaFileObject {
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();

        ClassOutput(String name) {
            super(URI.create("mem:///" + name.replace('.', '/') + ".class"), Kind.CLASS);
        }

        @Override
        public OutputStream openOutputStream() {
            return bytes;
        }
    }

    private static Compiled compile(Map<String, String> files, List<Diagnostic<? extends JavaFileObject>> out) {
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> collector = new DiagnosticCollector<>();
        StandardJavaFileManager standard = javac.getStandardFileManager(collector, Locale.ROOT, StandardCharsets.UTF_8);
        Map<String, ClassOutput> outputs = new LinkedHashMap<>();
        JavaFileManager manager = new ForwardingJavaFileManager<JavaFileManager>(standard) {
            @Override
            public JavaFileObject getJavaFileForOutput(Location location, String className, JavaFileObject.Kind kind, FileObject sibling) {
                ClassOutput output = new ClassOutput(className);
                outputs.put(className, output);
                return output;
            }
        };
        List<JavaFileObject> sources = new ArrayList<>();
        for (Map.Entry<String, String> file : files.entrySet()) {
            sources.add(new Source(file.getKey(), file.getValue()));
        }
        List<String> options = List.of("-proc:none", "-g", "-Xlint:none", "-nowarn", "-encoding", "UTF-8");
        boolean ok = javac.getTask(null, manager, collector, options, null, sources).call();
        if (!ok) {
            for (Diagnostic<? extends JavaFileObject> d : collector.getDiagnostics()) {
                if (d.getKind() == Diagnostic.Kind.ERROR) {
                    out.add(d);
                }
            }
            if (out.isEmpty()) {
                out.addAll(collector.getDiagnostics());
            }
            return null;
        }
        Map<String, byte[]> classes = new HashMap<>();
        for (Map.Entry<String, ClassOutput> entry : outputs.entrySet()) {
            classes.put(entry.getKey(), entry.getValue().bytes.toByteArray());
        }
        return new Compiled(classes, findMain(classes, files));
    }

    /** Prefer the public type named like the submitted file; else any class with main. */
    private static String findMain(Map<String, byte[]> classes, Map<String, String> files) {
        String preferred = files.keySet().iterator().next().replaceAll("\\.java$", "");
        MemoryLoader loader = new MemoryLoader(classes);
        String fallback = null;
        List<String> names = new ArrayList<>(classes.keySet());
        java.util.Collections.sort(names);
        for (String name : names) {
            try {
                Class<?> type = Class.forName(name, false, loader);
                Method main = type.getDeclaredMethod("main", String[].class);
                if (!Modifier.isStatic(main.getModifiers())) {
                    continue;
                }
                String simple = name.substring(name.lastIndexOf('.') + 1);
                if (simple.equals(preferred)) {
                    return name;
                }
                if (fallback == null && !name.contains("$")) {
                    fallback = name;
                }
            } catch (Throwable ignored) {
                // Not a runnable class.
            }
        }
        return fallback;
    }

    private static final class MemoryLoader extends ClassLoader {
        private final Map<String, byte[]> classes;

        MemoryLoader(Map<String, byte[]> classes) {
            super(CodeLeafJavaServer.class.getClassLoader());
            this.classes = classes;
        }

        @Override
        protected Class<?> findClass(String name) throws ClassNotFoundException {
            byte[] bytes = classes.get(name);
            if (bytes == null) {
                throw new ClassNotFoundException(name);
            }
            return defineClass(name, bytes, 0, bytes.length);
        }
    }

    // ── Execution ──────────────────────────────────────────────────────

    /** Bounded capture buffer; output beyond the limit is dropped and flagged. */
    private static final class Capture extends OutputStream {
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        final long limit;
        volatile boolean truncated;

        Capture(long limit) {
            this.limit = limit;
        }

        @Override
        public synchronized void write(int b) {
            if (bytes.size() >= limit) {
                truncated = true;
                return;
            }
            bytes.write(b);
        }

        @Override
        public synchronized void write(byte[] b, int off, int len) {
            int room = (int) Math.max(0, Math.min(len, limit - bytes.size()));
            if (room < len) {
                truncated = true;
            }
            bytes.write(b, off, room);
        }

        synchronized byte[] snapshot() {
            return bytes.toByteArray();
        }
    }

    /** Returns true when the process should be recycled after this request. */
    private static boolean runCase(Compiled compiled, String stdin, long timeoutMillis, long limit, int index) {
        InputStream savedIn = System.in;
        PrintStream savedOut = System.out;
        PrintStream savedErr = System.err;
        Properties savedProps = (Properties) System.getProperties().clone();
        Locale savedLocale = Locale.getDefault();
        TimeZone savedZone = TimeZone.getDefault();
        Capture out = new Capture(limit);
        Capture err = new Capture(limit);
        PrintStream outStream = new PrintStream(out, false, StandardCharsets.UTF_8);
        PrintStream errStream = new PrintStream(err, true, StandardCharsets.UTF_8);
        Set<Thread> before = new HashSet<>(Thread.getAllStackTraces().keySet());
        int[] exit = {0};
        MemoryLoader loader = new MemoryLoader(compiled.classes);
        Thread runner = new Thread(null, () -> {
            try {
                Class<?> type = Class.forName(compiled.mainClass, true, loader);
                Method main = type.getDeclaredMethod("main", String[].class);
                main.setAccessible(true);
                main.invoke(null, (Object) new String[0]);
            } catch (InvocationTargetException failure) {
                exit[0] = 1;
                printUncaught(failure.getCause() == null ? failure : failure.getCause(), errStream);
            } catch (Throwable failure) {
                exit[0] = 1;
                printUncaught(failure, errStream);
            }
        }, "main", STACK_BYTES);
        runner.setContextClassLoader(loader);

        currentCase = index;
        currentOut = out;
        currentErr = err;
        System.setIn(new ByteArrayInputStream(stdin.getBytes(StandardCharsets.UTF_8)));
        System.setOut(outStream);
        System.setErr(errStream);
        boolean timedOut = false;
        try {
            runner.start();
            runner.join(timeoutMillis);
            timedOut = runner.isAlive();
        } catch (InterruptedException interrupted) {
            timedOut = true;
        } finally {
            outStream.flush();
            errStream.flush();
            System.setIn(savedIn);
            System.setOut(savedOut);
            System.setErr(savedErr);
            System.setProperties(savedProps);
            Locale.setDefault(savedLocale);
            TimeZone.setDefault(savedZone);
            currentCase = -1;
            currentOut = null;
            currentErr = null;
        }
        if (index < 0) {
            return false; // warm-up run
        }
        String flags = (timedOut ? "T" : "") + (out.truncated || err.truncated ? "L" : "");
        PROTOCOL.println("CASE " + index + " " + (timedOut ? 124 : exit[0]) + " " + (flags.isEmpty() ? "-" : flags)
                + " " + B64.encodeToString(out.snapshot()) + " " + B64.encodeToString(err.snapshot()));
        if (timedOut) {
            PROTOCOL.println("DONE recycle");
            Runtime.getRuntime().halt(0);
        }
        // Threads the program left running would leak into later runs.
        for (Thread thread : Thread.getAllStackTraces().keySet()) {
            if (!before.contains(thread) && thread.isAlive() && thread != runner && !thread.isDaemon()) {
                return true;
            }
        }
        return false;
    }

    /** Mirrors the JVM's default uncaught-exception output, without server frames. */
    private static void printUncaught(Throwable error, PrintStream err) {
        err.println("Exception in thread \"main\" " + error);
        printFrames(error, err);
        Throwable cause = error.getCause();
        int depth = 0;
        while (cause != null && cause != error && depth++ < 10) {
            err.println("Caused by: " + cause);
            printFrames(cause, err);
            cause = cause.getCause();
        }
        err.flush();
    }

    private static void printFrames(Throwable error, PrintStream err) {
        for (StackTraceElement frame : error.getStackTrace()) {
            String cls = frame.getClassName();
            if (cls.startsWith("jdk.internal.reflect.") || cls.startsWith("java.lang.reflect.")
                    || cls.equals(CodeLeafJavaServer.class.getName()) || cls.startsWith(CodeLeafJavaServer.class.getName() + "$")) {
                break;
            }
            err.println("\tat " + frame);
        }
    }

    /** System.exit from a program: report what that case printed before the JVM ends. */
    private static void reportInterruptedCase() {
        int index = currentCase;
        Capture out = currentOut;
        Capture err = currentErr;
        if (index < 0 || out == null || err == null) {
            return;
        }
        try {
            System.out.flush();
            System.err.flush();
        } catch (Throwable ignored) {
            // Streams may already be closed.
        }
        String flags = out.truncated || err.truncated ? "L" : "-";
        PROTOCOL.println("EXITED " + index + " " + flags + " " + B64.encodeToString(out.snapshot()) + " "
                + B64.encodeToString(err.snapshot()));
        PROTOCOL.flush();
    }

    // ── Bytecode verification ──────────────────────────────────────────

    /**
     * Rejects programs whose compiled classes reference APIs that reach
     * outside the program: network, files, processes, reflection, class
     * loading, native code and deserialization. Only member references
     * (field/method/interface-method) and superclasses are checked, so the
     * JDK's own bootstrap plumbing for lambdas, records, string
     * concatenation and pattern switches is unaffected. Rejected programs
     * are run by the external fallback instead.
     */
    static final class Verifier {
        private static final String[] DENIED_OWNERS = {
            "java/net/", "javax/net/", "java/nio/channels/", "java/nio/file/", "java/lang/reflect/", "java/lang/foreign/",
            "java/lang/instrument/", "java/lang/invoke/MethodHandle", "java/lang/invoke/VarHandle",
            "java/lang/invoke/MethodType", "java/lang/ProcessBuilder", "java/lang/ProcessHandle", "java/lang/Process",
            "java/lang/ClassLoader", "java/lang/ModuleLayer", "java/lang/Module", "java/util/ServiceLoader",
            "java/util/logging/FileHandler", "java/util/logging/SocketHandler", "java/util/logging/LogManager",
            "java/util/ResourceBundle", "javax/tools/", "javax/annotation/processing/",
            "java/util/zip/ZipFile", "java/util/jar/", "java/lang/ref/Cleaner", "jdk/", "sun/", "com/sun/",
        };
        // Exact classes (a prefix would also catch e.g. FileNotFoundException).
        private static final Set<String> DENIED_EXACT = Set.of(
            "java/io/File", "java/io/FileInputStream", "java/io/FileOutputStream", "java/io/FileReader",
            "java/io/FileWriter", "java/io/FileDescriptor", "java/io/RandomAccessFile", "java/io/ObjectInputStream",
            "java/io/FilePermission", "java/io/Console");
        private static final Set<String> DENIED_SYSTEM = Set.of("load", "loadLibrary", "setIn", "setOut", "setErr", "setSecurityManager", "console");
        private static final Set<String> DENIED_RUNTIME = Set.of("exec", "load", "loadLibrary", "halt");
        private static final Set<String> DENIED_CLASS = Set.of(
            "forName", "getDeclaredMethod", "getDeclaredMethods", "getDeclaredField", "getDeclaredFields",
            "getDeclaredConstructor", "getDeclaredConstructors", "getMethod", "getMethods", "getField", "getFields",
            "getConstructor", "getConstructors", "newInstance", "getClassLoader", "getModule", "getProtectionDomain",
            "getResource", "getResourceAsStream", "getRecordComponents", "getEnclosingMethod");
        // Constructors that open a file by name.
        private static final Set<String> FILE_BY_NAME = Set.of("java/io/PrintWriter", "java/io/PrintStream", "java/util/Formatter");

        static String check(Map<String, byte[]> classes) {
            for (Map.Entry<String, byte[]> entry : classes.entrySet()) {
                String problem;
                try {
                    problem = scan(entry.getValue());
                } catch (RuntimeException malformed) {
                    problem = "unreadable class file";
                }
                if (problem != null) {
                    return entry.getKey().replace('/', '.') + " uses " + problem;
                }
            }
            return null;
        }

        private static String scan(byte[] bytes) {
            java.nio.ByteBuffer in = java.nio.ByteBuffer.wrap(bytes);
            in.position(8);
            int count = in.getShort() & 0xFFFF;
            String[] utf8 = new String[count];
            int[] classNames = new int[count];
            int[][] refs = new int[count][];
            int[] natName = new int[count];
            int[] natType = new int[count];
            for (int i = 1; i < count; i++) {
                int tag = in.get() & 0xFF;
                switch (tag) {
                    case 1: {
                        byte[] data = new byte[in.getShort() & 0xFFFF];
                        in.get(data);
                        utf8[i] = modifiedUtf8(data);
                        break;
                    }
                    case 3: case 4: in.getInt(); break;
                    case 5: case 6: in.getLong(); i++; break;
                    case 7: classNames[i] = in.getShort() & 0xFFFF; break;
                    case 8: case 16: case 19: case 20: in.getShort(); break;
                    case 9: case 10: case 11: refs[i] = new int[] {in.getShort() & 0xFFFF, in.getShort() & 0xFFFF}; break;
                    case 12: natName[i] = in.getShort() & 0xFFFF; natType[i] = in.getShort() & 0xFFFF; break;
                    case 15: in.get(); in.getShort(); break;
                    case 17: case 18: in.getShort(); in.getShort(); break;
                    default: throw new IllegalStateException("constant tag " + tag);
                }
            }
            in.getShort(); // access flags
            in.getShort(); // this class
            int superIndex = in.getShort() & 0xFFFF;
            if (superIndex != 0) {
                String superName = utf8[classNames[superIndex]];
                if (superName != null && denied(superName)) {
                    return superName.replace('/', '.');
                }
            }
            for (int i = 1; i < count; i++) {
                if (refs[i] == null) {
                    continue;
                }
                String owner = utf8[classNames[refs[i][0]]];
                String name = utf8[natName[refs[i][1]]];
                String type = utf8[natType[refs[i][1]]];
                if (owner == null || name == null) {
                    continue;
                }
                String problem = member(owner, name, type == null ? "" : type);
                if (problem != null) {
                    return problem;
                }
            }
            return null;
        }

        private static boolean denied(String owner) {
            if (DENIED_EXACT.contains(owner)) {
                return true;
            }
            for (String prefix : DENIED_OWNERS) {
                if (owner.startsWith(prefix)) {
                    return true;
                }
            }
            return false;
        }

        private static String member(String owner, String name, String type) {
            String label = owner.replace('/', '.') + "." + name;
            if (denied(owner)) {
                return label;
            }
            if (type.contains("Ljava/io/File;") || type.contains("Ljava/nio/file/") || type.contains("Ljava/nio/channels/")) {
                return label + " (file or channel argument)";
            }
            switch (owner) {
                case "java/lang/System": return DENIED_SYSTEM.contains(name) ? label : null;
                case "java/lang/Runtime": return DENIED_RUNTIME.contains(name) ? label : null;
                case "java/lang/Class": return DENIED_CLASS.contains(name) ? label : null;
                default: break;
            }
            if (name.equals("<init>") && FILE_BY_NAME.contains(owner) && type.startsWith("(Ljava/lang/String;")) {
                return label + " (opens a file by name)";
            }
            return null;
        }

        /** Class files store names in modified UTF-8; ASCII covers all JDK names. */
        private static String modifiedUtf8(byte[] data) {
            return new String(data, StandardCharsets.UTF_8);
        }
    }

    // ── Protocol ───────────────────────────────────────────────────────

    private static String b64(String text) {
        return B64.encodeToString(String.valueOf(text).getBytes(StandardCharsets.UTF_8));
    }

    private static final class Request {
        final Map<String, String> files = new LinkedHashMap<>();
        final List<String> stdins = new ArrayList<>();
        long timeoutMillis = 10000;
        long limit = 1 << 20;
        boolean trusted;

        static Request read(BufferedReader in) throws java.io.IOException {
            String line;
            Request request = null;
            while ((line = in.readLine()) != null) {
                if (line.equals("REQ")) {
                    request = new Request();
                } else if (request == null) {
                    continue;
                } else if (line.startsWith("FILE ")) {
                    String[] parts = line.split(" ", 3);
                    request.files.put(parts[1], new String(UNB64.decode(parts[2]), StandardCharsets.UTF_8));
                } else if (line.startsWith("TIMEOUT ")) {
                    request.timeoutMillis = Long.parseLong(line.substring(8).trim());
                } else if (line.startsWith("LIMIT ")) {
                    request.limit = Long.parseLong(line.substring(6).trim());
                } else if (line.startsWith("STDIN")) {
                    String data = line.length() > 6 ? line.substring(6) : "";
                    request.stdins.add(new String(UNB64.decode(data), StandardCharsets.UTF_8));
                } else if (line.equals("TRUSTED")) {
                    // Only CodeLeaf's own constant health probes send this.
                    request.trusted = true;
                } else if (line.equals("END")) {
                    return request;
                }
            }
            return null;
        }
    }
}
