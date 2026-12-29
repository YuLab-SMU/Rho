# Two successive summaries of datasets::airquality for a disposable Rho project.
args <- commandArgs(TRUE)
stopifnot(length(args) == 1L, args %in% c("complete","ozone"))
mode <- args[[1L]]
raw <- datasets::airquality
keep <- if (mode == "complete") complete.cases(raw) else !is.na(raw$Ozone)
by_month <- split(raw$Ozone[keep], raw$Month[keep])
index <- as.integer(names(by_month))
tab <- data.frame(month_key = sprintf("month-%02d", index), month = month.abb[index],
                  n = lengths(by_month), mean_ozone = round(vapply(by_month, mean, numeric(1)), 6))
dir.create("results", showWarnings = FALSE)
write.csv(tab, "results/monthly_ozone.csv", row.names = FALSE, quote = FALSE)
png("results/counts.png", width = 1800, height = 1100, res = 170)
par(mar = c(3.5,4,4,1), mgp = c(2.4,0.7,0), las = 1, bty = "n", fg = "#45506c")
x <- barplot(tab$n, names.arg = tab$month, col = ifelse(index %in% c(5,8), "#5042be", "#bac5df"),
             ylab = "Observations", ylim = c(0,33), border = NA, main = "Monthly ozone readings")
text(x, tab$n + 1.4, tab$n, font = 2, col = "#232648")
mtext(if (mode == "complete") "Complete cases across all variables" else "All observed ozone values",
      side = 3, line = 0.25, col = "#566078", cex = 0.86)
invisible(dev.off())
print(tab)
