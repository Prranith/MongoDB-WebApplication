"""Meeting: rooms, presence, host election and chat/reaction history.

Audio and video stay peer-to-peer (PeerJS); this service only tracks who is in
which room, who hosts it, and a bounded log of chat/reaction/participant
activity for late joiners.
"""
