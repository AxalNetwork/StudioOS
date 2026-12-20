# D886 owner ruling: Node core and browser adapters; Python is the Zoom sidecar boundary.
FROM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370 AS base
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/ms-playwright DISPLAY=:99 XDG_RUNTIME_DIR=/tmp/runtime-node
WORKDIR /app
# #9209: apt reads one fixed Debian snapshot, the one the base digest above was built from
# (its debuerreotype epoch), so two builds of one commit install the same packages. Every
# apt install, Playwright's system dependencies included, comes from this source. The
# installed list is written to /usr/share/meeting-bot/apt-packages.txt so rebuilds can be
# compared. Moving the date: README § Rebuilds and the apt snapshot.
# D9174 (#9174): moved past the base's epoch for security fixes (README step 2), and the base
# image's own packages are upgraded from that same snapshot, so the image scan's fixable
# HIGH/CRITICAL findings in libpam-modules, libzstd1 and librsvg2-2 clear. Moved again the same day for
# zlib1g's CVE-2026-85091 fix (1:1.2.13.dfsg-1+deb12u1, bookworm-security), which the 22:17Z scan found
# fixable. Moved to the 2026-12-03 23:23:39Z debian-security snapshot for libtiff6
# 4.5.0-6+deb12u5 (CVE-2026-12912, CVE-2026-52490). Moved to the 2026-12-08 23:26:07Z
# debian-security snapshot, the first whose amd64 index carries all three fixes the 2026-12-13 scan found:
# util-linux 2.38.1-5+deb12u4 (CVE-2026-53613), glibc 2.36-9+deb12u15 (CVE-2026-136270)
# and dbus 1.14.10-1~deb12u2 (CVE-2026-143951). Moved to the 2026-12-15 20:13:58Z
# debian-security snapshot for shadow's login and passwd 1:4.13.1+dfsg1-0+deb12u1
# (CVE-2026-150246), which the 2026-12-19 scan found fixable. Moved to the 2026-12-19
# 14:13:06Z debian-security snapshot, the first whose amd64 index carries libexpat1
# 2.5.0-1+deb12u6 (CVE-2026-113351, CVE-2026-115506, CVE-2026-117610, CVE-2026-118370,
# CVE-2026-137992). snapshot.debian.org serves the latest snapshot at or before this timestamp.
ARG DEBIAN_SNAPSHOT=20261219T141306Z
RUN printf '%s\n' \
      'Types: deb' "URIs: http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}" \
      'Suites: bookworm bookworm-updates' 'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' '' \
      'Types: deb' "URIs: http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}" \
      'Suites: bookworm-security' 'Components: main' \
      'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
      > /etc/apt/sources.list.d/debian.sources \
    && rm -f /etc/apt/sources.list \
    && printf '%s\n' 'Acquire::Check-Valid-Until "false";' 'Acquire::Retries "5";' > /etc/apt/apt.conf.d/99snapshot
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
    && apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && npx --no-install playwright install-deps chromium \
    && npx --no-install playwright install chromium \
    && apt-get install -y --no-install-recommends python3 python3-venv python3-gi pulseaudio xvfb libglib2.0-0 \
    && mkdir -p /usr/share/meeting-bot && dpkg-query -W > /usr/share/meeting-bot/apt-packages.txt \
    && rm -rf /var/lib/apt/lists/* /root/.npm \
    && chmod -R a+rX /ms-playwright
COPY zoom/requirements.txt ./zoom/requirements.txt
RUN python3 -m venv --system-site-packages /opt/zoom \
    && /opt/zoom/bin/pip install --no-cache-dir --only-binary=:all: --require-hashes -r zoom/requirements.txt \
    && /opt/zoom/bin/pip uninstall -y setuptools \
    && /opt/zoom/bin/python -c "from gi.repository import GLib; import zoom_meeting_sdk as z; assert all(hasattr(z, name) for name in ('InitSDK','InitParam','AuthContext','CreateAuthService','CreateMeetingService'))" \
    && mkdir -p /tmp/runtime-node && chown node:node /tmp/runtime-node && chmod 700 /tmp/runtime-node
ENV PATH=/opt/zoom/bin:$PATH

FROM base AS verified
COPY src ./src
COPY notice.mjs ./notice.mjs
COPY zoom/native.py zoom/sidecar.py zoom/requirements.txt zoom/check_runtime.py ./zoom/
RUN python3 zoom/check_runtime.py
COPY container-entry.sh ./container-entry.sh
COPY test/container_smoke.test.ts ./test/container_smoke.test.ts
RUN node --experimental-strip-types --no-warnings --test test/container_smoke.test.ts

FROM base AS runtime
# D9174: npm, npx and corepack are build tools (npm ci, playwright install above); the runtime runs
# `node` only (container-entry.sh). Removing them drops npm's bundled packages (brace-expansion) from
# the shipped image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY --from=verified --chown=node:node /app/src ./src
COPY --from=verified --chown=node:node /app/notice.mjs ./notice.mjs
COPY --from=verified --chown=node:node /app/zoom ./zoom
COPY --from=verified --chown=node:node /app/container-entry.sh ./container-entry.sh
USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "container-entry.sh"]
