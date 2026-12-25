"""CodeLeaf: a multilingual coding, assessment and collaboration platform.

Package layout
--------------
codeleaf.common      Platform kernel shared by every service. No business logic.
codeleaf.contracts   Interfaces, DTOs and domain events that services use to talk
                     to one another. Services depend on contracts, never on each
                     other's internals.
codeleaf.services    One package per feature. Each is a pluggable ServiceModule.
codeleaf.app         Composition root: loads the enabled services and builds the
                     ASGI application.
"""

__version__ = "2.0.0"
