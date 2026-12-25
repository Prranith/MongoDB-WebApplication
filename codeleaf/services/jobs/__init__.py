"""Jobs: the durable, lease-based job queue every instance shares.

Services register handlers for job kinds and submit work; jobs run inline in
the submitting request when capacity allows, otherwise they wait in MongoDB
and are drained by later requests (job polls, the drain webhook).
"""
