"""Meeting domain errors. Each maps to one HTTP status through its AppError base."""

from __future__ import annotations

from codeleaf.common.errors import Conflict, Forbidden, NotFound, PayloadTooLarge, ValidationFailed


class MeetingNotFound(NotFound):
    code = "MEETING_NOT_FOUND"

    def __init__(self) -> None:
        super().__init__("This meeting has ended or does not exist")


class ParticipantNotFound(NotFound):
    code = "PARTICIPANT_NOT_FOUND"

    def __init__(self) -> None:
        super().__init__("That participant is not in this meeting")


class NotAParticipant(Forbidden):
    code = "NOT_A_PARTICIPANT"

    def __init__(self) -> None:
        super().__init__("Join the meeting first")


class PeerNotOwned(Forbidden):
    code = "PEER_NOT_OWNED"

    def __init__(self) -> None:
        super().__init__("This participant does not belong to your account")


class NotHost(Forbidden):
    code = "NOT_HOST"

    def __init__(self) -> None:
        super().__init__("Only the meeting host can do that")


class RemovedFromMeeting(NotFound):
    """An administrator removed this participant: to them the meeting is gone (their browser leaves the call)."""

    code = "REMOVED_FROM_MEETING"

    def __init__(self) -> None:
        super().__init__("Meeting not found: an administrator removed you from it")


class AccountAlreadyJoined(Forbidden):
    code = "ACCOUNT_ALREADY_JOINED"

    def __init__(self) -> None:
        super().__init__("Your account is already in this meeting from another window")


class CreatorAlreadyPresent(Forbidden):
    code = "CREATOR_ALREADY_PRESENT"

    def __init__(self) -> None:
        super().__init__("The meeting creator is already in the meeting")


class DisplayNameTaken(Conflict):
    code = "DISPLAY_NAME_TAKEN"

    def __init__(self) -> None:
        super().__init__("A participant with that name is already in the meeting")


class CannotRemoveHost(Conflict):
    code = "CANNOT_REMOVE_HOST"

    def __init__(self) -> None:
        super().__init__("The host cannot remove themselves; leave or end the meeting instead")


class MeetingEnded(Conflict):
    code = "MEETING_ENDED"

    def __init__(self) -> None:
        super().__init__("Meeting ended by the host")


class MediaServerNotInUse(Conflict):
    code = "MEDIA_SERVER_NOT_IN_USE"

    def __init__(self) -> None:
        super().__init__("This meeting uses direct connections")


class MeetingBusy(Conflict):
    code = "MEETING_BUSY"

    def __init__(self) -> None:
        super().__init__("The meeting is changing right now. Please try again.")


class RoomNumberUnavailable(Conflict):
    code = "ROOM_NUMBER_UNAVAILABLE"

    def __init__(self) -> None:
        super().__init__("Could not allocate a meeting number. Please try again.")


class InvalidMeetingInput(ValidationFailed):
    """A field failed a domain rule (bad peer id, empty chat text...)."""


class UnsupportedEvent(ValidationFailed):
    code = "UNSUPPORTED_EVENT"

    def __init__(self, kind: str) -> None:
        super().__init__("Unsupported meeting event type", details={"type": kind[:40]})


class EventPayloadTooLarge(PayloadTooLarge):
    def __init__(self, limit: int) -> None:
        super().__init__(f"Event payload must be at most {limit} bytes", details={"limit": limit})
