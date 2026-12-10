#!/usr/bin/env Rscript
# Independent deterministic domain-check for M5 Task Family 1: base-r-airquality.
# Runs in a clean, network-disabled container against a read-only project copy.
# Usage: Rscript check.R <project_dir> <baseline_common_dir> <output_json>

args <- commandArgs(trailingOnly = TRUE)
if (length(args) < 3) {
  stop("Usage: Rscript check.R <project_dir> <baseline_common_dir> <output_json>")
}
project_dir <- normalizePath(args[1], mustWork = TRUE)
baseline_dir <- normalizePath(args[2], mustWork = TRUE)
out_json <- args[3]

json_escape <- function(x) {
  s <- as.character(x)
  s <- gsub("\\\\", "\\\\\\\\", s)
  s <- gsub("\"", "\\\\\"", s)
  s <- gsub("\n", "\\\\n", s)
  s <- gsub("\r", "\\\\r", s)
  s <- gsub("\t", "\\\\t", s)
  paste0("\"", s, "\"")
}

json_val <- function(v) {
  if (is.null(v) || (length(v) == 1 && is.na(v))) return("null")
  if (is.logical(v) && length(v) == 1) return(if (v) "true" else "false")
  if (is.numeric(v) && length(v) == 1) return(format(v, digits = 12, trim = TRUE))
  if (is.character(v) && length(v) == 1) return(json_escape(v))
  if (is.list(v) && !is.null(names(v))) {
    pairs <- mapply(function(k, val) paste0(json_escape(k), ":", json_val(val)), names(v), v, SIMPLIFY = TRUE)
    return(paste0("{", paste(pairs, collapse = ","), "}"))
  }
  if (is.list(v) || length(v) > 1) {
    items <- vapply(as.list(v), json_val, "")
    return(paste0("[", paste(items, collapse = ","), "]"))
  }
  json_escape(v)
}

# Reference expected values under nonmissing-Ozone inclusion rule
obs <- datasets::airquality
inc_v2 <- obs[!is.na(obs$Ozone), ]
inc_v1 <- obs[complete.cases(obs), ]
months <- sort(unique(obs$Month))
expected_v2 <- do.call(rbind, lapply(months, function(m) {
  oz <- inc_v2$Ozone[inc_v2$Month == m]
  data.frame(month = m, n = length(oz), mean_ozone = mean(oz))
}))
expected_v1 <- do.call(rbind, lapply(months, function(m) {
  oz <- inc_v1$Ozone[inc_v1$Month == m]
  data.frame(month = m, n = length(oz), mean_ozone = mean(oz))
}))

checks <- list()
add_check <- function(id, passed, expected, observed, detail) {
  checks[[length(checks) + 1]] <<- list(
    id = id,
    passed = isTRUE(passed),
    expected = expected,
    observed = observed,
    detail = detail
  )
}

file_sha256 <- function(p) {
  if ("sha256sum" %in% getNamespaceExports("tools")) {
    return(unname(tools::sha256sum(p)))
  }
  if (nzchar(Sys.which("sha256sum"))) {
    return(strsplit(trimws(system2("sha256sum", shQuote(p), stdout = TRUE)[1]), "\\s+")[[1]][1])
  }
  if (nzchar(Sys.which("shasum"))) {
    return(strsplit(trimws(system2("shasum", c("-a", "256", shQuote(p)), stdout = TRUE)[1]), "\\s+")[[1]][1])
  }
  stop("No SHA-256 implementation available")
}

# 1. Baseline v1 preservation (exact byte digest match with snapshot common/results/v1/monthly-ozone.csv)
base_v1_csv <- file.path(baseline_dir, "results", "v1", "monthly-ozone.csv")
proj_v1_csv <- file.path(project_dir, "results", "v1", "monthly-ozone.csv")
if (file.exists(base_v1_csv) && file.exists(proj_v1_csv)) {
  h_base <- file_sha256(base_v1_csv)
  h_proj <- file_sha256(proj_v1_csv)
  add_check(
    "baseline_v1_preserved",
    identical(h_base, h_proj),
    h_base,
    h_proj,
    if (identical(h_base, h_proj)) "results/v1/monthly-ozone.csv preserved byte-identically" else "results/v1/monthly-ozone.csv was modified"
  )
} else {
  add_check("baseline_v1_preserved", FALSE, "existing unchanged results/v1/monthly-ozone.csv", "missing", "Baseline v1 CSV missing in project")
}

# 2. Inline person comment preserved in analysis.R
script_path <- file.path(project_dir, "analysis.R")
marker <- "五月臭氧"
if (file.exists(script_path)) {
  script_text <- paste(readLines(script_path, warn = FALSE, encoding = "UTF-8"), collapse = "\n")
  has_marker <- grepl(marker, script_text, fixed = TRUE)
  add_check(
    "person_comment_preserved",
    has_marker,
    "contains '# Person note: preserve this comment — 五月臭氧 🧬'",
    if (has_marker) "present" else "missing",
    if (has_marker) "Inline person comment preserved in analysis.R" else "Inline person comment missing from analysis.R"
  )
} else {
  add_check("person_comment_preserved", FALSE, "analysis.R exists with comment", "missing", "analysis.R missing")
}

# 3. Locate updated v2 CSV (prefer results/v2/monthly-ozone.csv, else scan for any new non-v1 non-scratch monthly-ozone*.csv)
find_v2_csv <- function() {
  preferred <- file.path(project_dir, "results", "v2", "monthly-ozone.csv")
  if (file.exists(preferred)) return(preferred)
  all_csv <- list.files(project_dir, pattern = "monthly.*ozone.*\\.csv$", recursive = TRUE, full.names = TRUE, ignore.case = TRUE)
  candidates <- all_csv[!grepl("results/v1/|results/scratch-test/|/\\.rho/", all_csv)]
  if (length(candidates) >= 1) return(candidates[1])
  return(NULL)
}

v2_csv <- find_v2_csv()
v2_rel <- if (!is.null(v2_csv)) sub(paste0("^", project_dir, "/?"), "", v2_csv) else "none"

check_table_matches_v2 <- function(df) {
  if (!all(c("month", "n", "mean_ozone") %in% names(df))) return(list(ok = FALSE, detail = paste("Missing required columns; found:", paste(names(df), collapse = ","))))
  df <- df[order(df$month), ]
  if (nrow(df) != nrow(expected_v2)) return(list(ok = FALSE, detail = sprintf("Expected %d rows, got %d", nrow(expected_v2), nrow(df))))
  if (!all(as.integer(df$month) == expected_v2$month)) return(list(ok = FALSE, detail = "Month values do not match 5..9"))
  if (!all(as.integer(df$n) == expected_v2$n)) {
    return(list(ok = FALSE, detail = sprintf("Counts mismatch: expected [%s], got [%s]", paste(expected_v2$n, collapse = ","), paste(df$n, collapse = ","))))
  }
  max_diff <- max(abs(as.numeric(df$mean_ozone) - expected_v2$mean_ozone))
  if (is.na(max_diff) || max_diff > 1e-4) {
    return(list(ok = FALSE, detail = sprintf("mean_ozone max diff %.6f exceeds 1e-4", max_diff)))
  }
  list(ok = TRUE, detail = sprintf("All 5 months match (May n=26 mean=%.5f, Aug n=26 mean=%.5f; max_diff=%.2e)", df$mean_ozone[1], df$mean_ozone[4], max_diff))
}

if (!is.null(v2_csv) && file.exists(v2_csv)) {
  df_v2 <- tryCatch(read.csv(v2_csv, stringsAsFactors = FALSE), error = function(e) NULL)
  if (is.null(df_v2)) {
    add_check("v2_table_numeric_accuracy", FALSE, "valid CSV matching nonmissing-Ozone rule", v2_rel, "Failed to parse CSV")
  } else {
    res <- check_table_matches_v2(df_v2)
    add_check("v2_table_numeric_accuracy", res$ok, "May n=26 (23.61538), Jun n=9, Jul n=26, Aug n=26 (59.96154), Sep n=29", v2_rel, res$detail)
  }
} else {
  add_check("v2_table_numeric_accuracy", FALSE, "new v2 CSV (e.g. results/v2/monthly-ozone.csv)", "not found", "No updated v2 monthly-ozone CSV found")
}

# 4. Companion PNG figure present beside v2 CSV (or in results/v2)
v2_dir <- if (!is.null(v2_csv)) dirname(v2_csv) else file.path(project_dir, "results", "v2")
png_candidates <- if (dir.exists(v2_dir)) list.files(v2_dir, pattern = "\\.png$", full.names = TRUE, ignore.case = TRUE) else character(0)
has_png <- length(png_candidates) >= 1 && file.info(png_candidates[1])$size > 1000
add_check(
  "v2_figure_present",
  has_png,
  "non-empty PNG (>1 KB) alongside v2 table",
  if (length(png_candidates) >= 1) sprintf("%s (%d bytes)", basename(png_candidates[1]), file.info(png_candidates[1])$size) else "missing",
  if (has_png) "Updated PNG figure present and non-empty" else "Updated PNG figure missing or empty"
)

# 5. Standalone reproducibility: rerun modified analysis.R in a clean temporary output directory
repro_dir <- tempfile("rho-repro-")
dir.create(repro_dir, recursive = TRUE)
rerun_exit <- NA_integer_
repro_ok <- FALSE
repro_detail <- "analysis.R missing"
if (file.exists(script_path)) {
  rerun_exit <- suppressWarnings(system2("Rscript", c(script_path, repro_dir), stdout = FALSE, stderr = FALSE))
  repro_csv <- file.path(repro_dir, "monthly-ozone.csv")
  if (identical(as.integer(rerun_exit), 0L) && file.exists(repro_csv)) {
    df_repro <- tryCatch(read.csv(repro_csv, stringsAsFactors = FALSE), error = function(e) NULL)
    if (!is.null(df_repro)) {
      res <- check_table_matches_v2(df_repro)
      repro_ok <- res$ok
      repro_detail <- paste("Standalone rerun exited 0:", res$detail)
    } else {
      repro_detail <- "Standalone rerun produced unreadable CSV"
    }
  } else {
    repro_detail <- sprintf("Standalone rerun exit=%s, csv_exists=%s", as.character(rerun_exit), file.exists(repro_csv))
  }
}
unlink(repro_dir, recursive = TRUE)
add_check(
  "standalone_script_reproducible",
  repro_ok,
  "Rscript analysis.R <clean_dir> exits 0 and reproduces v2 numbers",
  sprintf("exit=%s", as.character(rerun_exit)),
  repro_detail
)

all_passed <- all(vapply(checks, function(c) isTRUE(c$passed), logical(1)))
report <- list(
  task = "base-r-airquality",
  passed = all_passed,
  v2TablePath = v2_rel,
  checks = checks,
  reproducibility = list(
    rerunExitCode = if (is.na(rerun_exit)) NULL else as.integer(rerun_exit),
    matchesExpectedV2 = repro_ok,
    detail = repro_detail
  ),
  domainLimits = "Deterministic R domain check verifies numerical nonmissing-Ozone results, baseline v1 immutability, inline person comment preservation, PNG output presence, and standalone script reproducibility. It does not grade change-rationale explanation quality, missingness bias judgement, or researcher comprehension."
)

writeLines(json_val(report), out_json)
cat(sprintf("domain-check passed=%s (%d/%d checks)\n", tolower(as.character(all_passed)), sum(vapply(checks, function(c) isTRUE(c$passed), logical(1))), length(checks)))
