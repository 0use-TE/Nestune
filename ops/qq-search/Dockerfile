ARG BASE_IMAGE=nestune-qq-api-test:0.9.0
FROM ${BASE_IMAGE}
COPY --chmod=0444 patch.py /tmp/nestune-qq-search.py
RUN python /tmp/nestune-qq-search.py
