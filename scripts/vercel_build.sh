# The Vercel build (vercel.json "buildCommand": sh scripts/vercel_build.sh).
#  1. build_web.py check   fail the deployment if the committed public/ is out of date
#  2. build_web.py prune   keep web/ images out of the function (the CDN serves them)
#  3. precompile_runtimes  warm code runtimes; optional, never fails the build
set -e
PY=$(command -v python3 || command -v python)
"$PY" scripts/build_web.py check
"$PY" scripts/build_web.py prune
"$PY" scripts/precompile_runtimes.py || echo '[precompile] failed; runtimes are prepared at first use'
