FROM node:22-bookworm-slim

ARG RHO_VERSION=0.5.12
ARG CLAUDE_CODE_VERSION=2.1.337

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    git \
    locales \
    procps \
    python3 \
    r-base-core \
    r-cran-jsonlite \
  && sed -i 's/^# *en_US.UTF-8 UTF-8/en_US.UTF-8 UTF-8/' /etc/locale.gen \
  && locale-gen en_US.UTF-8 \
  && rm -rf /var/lib/apt/lists/*

ENV LANG=en_US.UTF-8 \
    LC_ALL=en_US.UTF-8

RUN npm install -g \
    "@rho-workspace/rho@${RHO_VERSION}" \
    "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
  && npm cache clean --force

# Verify pinned tools and headless R PNG generation at build time.
RUN rho --version \
  && claude --version \
  && Rscript --version \
  && python3 --version \
  && Rscript -e 'library(jsonlite); png("/tmp/sanity.png", width=400, height=300); plot(1:5); dev.off(); stopifnot(file.info("/tmp/sanity.png")$size > 1000); unlink("/tmp/sanity.png")'

# Common offline bioinformatics / statistics packages for public benchmark A/B runs (e.g. BixBench).
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3-matplotlib \
    python3-numpy \
    python3-openpyxl \
    python3-pandas \
    python3-scipy \
    python3-statsmodels \
    r-cran-ggplot2 \
    r-cran-multcomp \
    r-cran-readxl \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -c "import numpy, pandas, scipy, statsmodels, openpyxl, matplotlib" \
  && Rscript -e "library(readxl); library(multcomp); library(ggplot2)"

# Use a dedicated non-root user so Claude Code runs cleanly without root restrictions.
RUN userdel -r node 2>/dev/null || true \
  && useradd -m -u 1000 -s /bin/bash bench

RUN mkdir -p /opt/rho-bench /input /out
COPY entrypoint.mjs domain-check.mjs entrypoint-ab.mjs bixbench-grade.mjs /opt/rho-bench/
RUN chmod 0555 /opt/rho-bench/entrypoint.mjs /opt/rho-bench/domain-check.mjs /opt/rho-bench/entrypoint-ab.mjs /opt/rho-bench/bixbench-grade.mjs

USER bench
WORKDIR /home/bench

ENTRYPOINT ["node", "/opt/rho-bench/entrypoint.mjs"]
