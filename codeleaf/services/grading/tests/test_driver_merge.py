from __future__ import annotations

import pytest

from codeleaf.services.grading.infrastructure.driver_merge import AppendDriverMerger, JavaDriverMerger


@pytest.mark.parametrize("code, driver", [
    ("def solve(x):\n    return x", "print(solve(input()))"),                                  # python
    ("int add(int a, int b) { return a + b; }", "#include <stdio.h>\nint main() { return 0; }"),  # c / c++
    ("function solve(x) { return x; }", "console.log(solve(readline()));"),                   # javascript
])
def test_non_java_languages_append_the_driver(code, driver) -> None:
    assert AppendDriverMerger().merge(code, driver) == f"{code}\n\n{driver}"


def test_an_empty_driver_leaves_the_code_unchanged() -> None:
    assert AppendDriverMerger().merge("code", "") == "code"
    assert JavaDriverMerger().merge("class A {}", "") == "class A {}"


def test_java_hoists_and_deduplicates_imports_and_drops_the_students_public() -> None:
    code = "import java.util.*;\nimport java.io.*;\npublic class Solution {\n    int f() { return 1; }\n}"
    driver = ("import java.util.*;\nimport static java.lang.Math.max;\n"
              "public class Main {\n    public static void main(String[] a) { new Solution().f(); }\n}")

    merged = JavaDriverMerger().merge(code, driver)

    assert merged.startswith("import java.util.*;\nimport java.io.*;\nimport static java.lang.Math.max;\n\n")
    assert merged.count("import java.util.*;") == 1
    assert "\nclass Solution {" in merged and "public class Solution" not in merged
    assert "public class Main" in merged
    assert merged.index("class Solution") < merged.index("public class Main")


def test_java_renames_a_student_class_that_clashes_with_the_driver() -> None:
    code = "public class Main {\n    public Main() {}\n    static Main make() { return new Main(); }\n}"
    driver = "public class Main {\n    public static void main(String[] a) {}\n}\nclass UserSolution {}"

    merged = JavaDriverMerger().merge(code, driver)

    assert "class UserSolution2 {" in merged
    assert "public UserSolution2()" in merged and "new UserSolution2()" in merged
    assert merged.count("class Main") == 1
