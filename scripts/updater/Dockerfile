# The updater of one version of Yana: a container of this image puts that version in place of the installed one. Built
# by scripts/release.sh, which adds the version's files as `release/`.
FROM docker:29.10.2-cli
RUN apk add --no-cache bash coreutils
COPY update.sh /update.sh
COPY release /release
CMD ["bash", "/update.sh"]
