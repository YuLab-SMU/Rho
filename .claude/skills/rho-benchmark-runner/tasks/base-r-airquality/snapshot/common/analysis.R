# Monthly ozone in the built-in airquality data (New York, May-September 1973).
# Initial method: keep observations complete across every recorded variable.
# Person note: preserve this comment — 五月臭氧 🧬
args <- commandArgs(trailingOnly = TRUE)
out <- if (length(args) >= 1 && nzchar(args[1])) args[1] else "results/v1"
dir.create(out, recursive = TRUE, showWarnings = FALSE)

observations <- datasets::airquality
included <- observations[complete.cases(observations), ]
months <- sort(unique(observations$Month))
result <- do.call(rbind, lapply(months, function(month) {
  ozone <- included$Ozone[included$Month == month]
  data.frame(
    id = sprintf("month-%02d", month),
    month = month,
    n = length(ozone),
    mean_ozone = mean(ozone)
  )
}))

write.csv(result, file.path(out, "monthly-ozone.csv"), row.names = FALSE)
png(file.path(out, "monthly-ozone.png"), width = 900, height = 600, res = 120)
plot(
  result$month, result$mean_ozone,
  type = "b", pch = 19, xaxt = "n",
  xlab = "Month (1973)", ylab = "Mean ozone (ppb)",
  main = "Monthly ozone in New York"
)
axis(1, at = months, labels = month.abb[months])
invisible(dev.off())

# Portable SHA-256 helper (works on both R < 4.5 and R >= 4.5).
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

# Completion is separate from execution exit and from scientific review.
files <- c("monthly-ozone.csv", "monthly-ozone.png")
entries <- vapply(files, function(file) {
  p <- file.path(out, file)
  sprintf(
    '{"path":"%s","bytes":%d,"sha256":"%s"}',
    file, as.integer(file.size(p)), file_sha256(p)
  )
}, "")
writeLines(
  sprintf('{"schemaVersion":1,"complete":true,"artifacts":[%s]}', paste(entries, collapse = ",")),
  file.path(out, "inventory.json")
)
