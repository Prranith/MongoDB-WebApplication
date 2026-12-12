import importlib.util
import os
import unittest
from unittest.mock import MagicMock, patch

from services.exam.room_service import RoomService
from services.submission.submission_service import SubmissionService
from services.leaderboard.leaderboard_service import LeaderboardService
from services.proctoring.proctoring_service import ProctoringService
from services.compiler import compiler_service
from services.compiler.compiler_service import CompilerService

HAS_JAVA_RUNTIME = importlib.util.find_spec("pythonmonkey") is not None
# With the built-in runtime switched off there is nothing else to run code with.
BUILTIN_OFF = {"CODELEAF_SANDBOX": "0"}


class TestServices(unittest.TestCase):
    def test_normalize_values(self):
        doc1 = {"_id": "123", "score": 100.0, "details": {"active": True, "$oid": "xyz"}}
        doc2 = {"score": 100, "details": {"active": True}}
        norm1 = SubmissionService._normalize_doc(doc1)
        norm2 = SubmissionService._normalize_doc(doc2)
        self.assertEqual(norm1, norm2)

    def test_query_grading(self):
        res1 = [{"name": "Alice", "age": 25.0}, {"name": "Bob", "age": 30}]
        res2 = [{"name": "Bob", "age": 30.0}, {"name": "Alice", "age": 25}]
        grade = SubmissionService.grade_query_answer(res1, res2)
        self.assertTrue(grade["match"])
        self.assertEqual(grade["score"], 1)

    def test_java_sanitizer(self):
        code = "public class Solution { public Solution() {} public void solve() {} }"
        sanitized = CompilerService._sanitize_java_code(code)
        self.assertEqual(sanitized, code)

    def test_java_entry_class_preserves_submitted_name(self):
        code = "public class Solution { public static void main(String[] args) {} }"
        self.assertEqual(CompilerService._java_entry_class(code), "Solution")

    def test_java_entry_class_uses_main_method_class(self):
        code = "class Solution {} public class Runner { public static void main(String[] args) {} }"
        self.assertEqual(CompilerService._java_entry_class(code), "Runner")

    def test_java_entry_class_preserves_arbitrary_submitted_class(self):
        code = "public class ContestEntry { public static void main(String[] args) {} }"
        self.assertEqual(CompilerService._java_entry_class(code), "ContestEntry")

    def test_java_entry_class_uses_workspace_filename_without_source_rewrite(self):
        code = "public class Test { public static void main(String[] args) {} }"
        self.assertEqual(CompilerService._java_entry_class(code, "Dynamic Programming/Test.java"), "Test")
        launcher = CompilerService._java_launcher_source(code, "Test")
        self.assertIn("class Test", launcher)
        self.assertIn("Test.main(args)", launcher)
        self.assertIn("main(String[] args) throws Exception", launcher)
        self.assertNotIn("public class Test", launcher)

    def test_java_entry_class_does_not_fallback_to_main(self):
        self.assertEqual(CompilerService._java_entry_class("System.out.println(1);"), "")

    def test_java_playground_rejects_public_class_filename_mismatch(self):
        result = CompilerService.run_code(
            "java", "public class Test { public static void main(String[] args) {} }",
            filename="solution.java", strict_java_filename=True,
        )
        self.assertNotEqual(result["code"], 0)
        self.assertIn("filename/class mismatch", result["stderr"])

    @unittest.skipUnless(HAS_JAVA_RUNTIME, "pythonmonkey is not installed")
    def test_java_playground_uses_submitted_filename(self):
        result = CompilerService.run_code(
            "java", "public class Solution { public static void main(String[] args) { System.out.print(\"OK\"); } }",
            filename="Solution.java", strict_java_filename=True,
        )
        self.assertEqual(result["code"], 0)
        self.assertEqual(result["stdout"], "OK")

    @patch("requests.get")
    @patch("requests.post")
    @patch.dict(os.environ, BUILTIN_OFF)
    def test_code_execution_never_calls_an_external_service(self, post, get):
        for language, source in {"python": "print('ok')", "c": "int main(void){return 0;}", "cpp": "int main(){}"}.items():
            with self.subTest(language=language):
                result = CompilerService.run_code(language, source)
                self.assertNotEqual(result["code"], 0)
                self.assertEqual(result["engine"], "unavailable")
                self.assertNotIn("Piston", result["stderr"])
        post.assert_not_called()
        get.assert_not_called()

    @patch("requests.post")
    def test_java_filename_mismatch_is_rejected_before_running(self, post):
        result = CompilerService.run_code(
            "java",
            "public class Solution { public static void main(String[] args) {} }",
            filename="main.java",
            strict_java_filename=True,
        )

        self.assertNotEqual(result["code"], 0)
        self.assertIn("filename/class mismatch", result["stderr"])
        post.assert_not_called()

    def test_extract_sub_metrics(self):
        subs = {
            "q1": '{"score": 10, "submittedAt": 1000}',
            "q2": '{"score": 0, "submittedAt": 2000}',
            "q3": 'malformed json'
        }
        answered, correct, last_time = LeaderboardService._extract_sub_metrics(subs)
        self.assertEqual(answered, 3)
        self.assertEqual(correct, 1)
        self.assertEqual(last_time, 2000)

if __name__ == "__main__":
    unittest.main()
