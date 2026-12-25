"""Platform kernel shared by every service.

Nothing in this package knows about exams, meetings or any other feature.
Modules here may depend on each other and on third-party libraries, but never
on ``codeleaf.services`` or ``codeleaf.contracts``.
"""
