#!/usr/bin/env Rscript

# Download PAHO's public Tableau "2. Total cases Table" as a PDF snapshot and
# a machine-readable CSV, validate both exports, and write local review files.
# This is deliberately local-only: it never authenticates to Google or edits a
# Google Sheet, repository dataset, or deployed website.

suppressPackageStartupMessages({
  library(chromote)
  library(dplyr)
  library(httr2)
  library(jsonlite)
  library(pdftools)
  library(readr)
  library(stringr)
})

PAHO_SOURCE_PAGE <- "https://www.paho.org/en/topics/malaria/malaria-indicators"
PAHO_WRAPPER_URL <- paste0(
  "https://ais.paho.org/phip/viz/",
  "malaria_surv_indicators_popup_v2.asp"
)
PAHO_METRIC_SCOPE <- "Total confirmed malaria cases (all species)"
PAHO_EXPECTED_COUNTRIES <- c(
  "Bolivia", "Brazil", "Colombia", "Costa Rica", "Dominican Republic",
  "Ecuador", "French Guiana", "Guatemala", "Guyana", "Haiti", "Honduras",
  "Mexico", "Nicaragua", "Panama", "Peru", "Venezuela"
)

`%||%` <- function(value, fallback) {
  if (is.null(value) || !length(value)) fallback else value
}

parse_args <- function(args) {
  options <- list(
    output = "data/paho_raw_import_latest.csv",
    review_output = "data/paho_latest_total_cases_review.csv",
    pdf_output = "data/paho_total_cases_latest.pdf",
    screenshot_output = "",
    skip_pdf = FALSE
  )

  for (arg in args) {
    if (identical(arg, "--skip-pdf")) options$skip_pdf <- TRUE
    if (startsWith(arg, "--output=")) {
      options$output <- sub("^--output=", "", arg)
    }
    if (startsWith(arg, "--review-output=")) {
      options$review_output <- sub("^--review-output=", "", arg)
    }
    if (startsWith(arg, "--pdf-output=")) {
      options$pdf_output <- sub("^--pdf-output=", "", arg)
    }
    if (startsWith(arg, "--screenshot-output=")) {
      options$screenshot_output <- sub("^--screenshot-output=", "", arg)
    }
  }

  options
}

ensure_parent_directory <- function(path) {
  directory <- dirname(path)
  if (!dir.exists(directory)) {
    dir.create(directory, recursive = TRUE, showWarnings = FALSE)
  }
}

response_error <- function(response, label) {
  status <- resp_status(response)
  if (status >= 200 && status < 300) return(invisible(response))
  stop(label, " returned HTTP ", status, ".", call. = FALSE)
}

get_trusted_dashboard_url <- function() {
  response <- request(PAHO_WRAPPER_URL) |>
    req_user_agent("Menzies-Malaria-vivax-repository/PAHO-import") |>
    req_timeout(seconds = 60) |>
    req_retry(max_tries = 3) |>
    req_perform()
  response_error(response, "PAHO dashboard wrapper")

  html <- resp_body_string(response)
  match <- str_match(
    html,
    "(https://phip\\.paho\\.org/trusted/[^\\\"'<>[:space:]]+)"
  )[, 2]

  if (is.na(match) || !nzchar(match)) {
    stop(
      "The PAHO wrapper did not contain a trusted Tableau dashboard URL.",
      call. = FALSE
    )
  }

  str_replace_all(match, fixed("&amp;"), "&")
}

trusted_csv_url <- function(dashboard_url) {
  csv_url <- str_replace(
    dashboard_url,
    "/Home\\?.*$",
    "/2_TotalcasesTable.csv?:showVizHome=no"
  )
  if (identical(csv_url, dashboard_url)) {
    stop("Could not construct the PAHO Tab 2 CSV URL.", call. = FALSE)
  }
  csv_url
}

download_source_csv <- function() {
  dashboard_url <- get_trusted_dashboard_url()
  cookie_file <- tempfile("paho-cookies-")
  on.exit(unlink(cookie_file, force = TRUE), add = TRUE)

  response <- request(trusted_csv_url(dashboard_url)) |>
    req_user_agent("Menzies-Malaria-vivax-repository/PAHO-import") |>
    req_cookie_preserve(cookie_file) |>
    req_options(followlocation = TRUE, maxredirs = 10) |>
    req_timeout(seconds = 180) |>
    req_perform()
  response_error(response, "PAHO Tableau CSV export")

  content_type <- resp_header(response, "content-type") %||% ""
  body <- resp_body_raw(response)
  prefix <- rawToChar(head(body, min(length(body), 20)))
  if (!str_detect(content_type, regex("text/csv", ignore_case = TRUE)) ||
      str_detect(prefix, regex("<html|<!doctype", ignore_case = TRUE))) {
    stop(
      "PAHO Tableau did not return a CSV file. The export interface may have changed.",
      call. = FALSE
    )
  }

  source_path <- tempfile(fileext = ".csv")
  on.exit(unlink(source_path, force = TRUE), add = TRUE)
  writeBin(body, source_path)
  read_csv(
    source_path,
    col_types = cols(
      Country = col_character(),
      `Year of Year` = col_integer(),
      `Final Confirmed` = col_number()
    ),
    locale = locale(grouping_mark = ","),
    na = c("", "NA", "Null"),
    name_repair = "minimal",
    show_col_types = FALSE
  )
}

validate_source_table <- function(table) {
  required <- c("Country", "Year of Year", "Final Confirmed")
  missing <- setdiff(required, names(table))
  if (length(missing)) {
    stop(
      "PAHO CSV is missing required columns: ",
      paste(missing, collapse = ", "),
      call. = FALSE
    )
  }

  if (nrow(table) < 425) {
    stop(
      "PAHO CSV has only ", nrow(table),
      " rows; at least 425 country-year rows were expected.",
      call. = FALSE
    )
  }

  countries <- unique(table$Country)
  missing_countries <- setdiff(c("All", PAHO_EXPECTED_COUNTRIES), countries)
  if (length(missing_countries)) {
    stop(
      "PAHO CSV is missing expected labels: ",
      paste(missing_countries, collapse = ", "),
      call. = FALSE
    )
  }

  if (any(is.na(table$Country)) || any(is.na(table$`Year of Year`))) {
    stop("PAHO CSV contains a blank country or year.", call. = FALSE)
  }

  duplicate_keys <- table |>
    count(Country, `Year of Year`) |>
    filter(n > 1)
  if (nrow(duplicate_keys)) {
    stop("PAHO CSV contains duplicate country-year rows.", call. = FALSE)
  }

  if (min(table$`Year of Year`) > 2000 || max(table$`Year of Year`) < 2024) {
    stop(
      "PAHO CSV no longer covers the expected 2000-to-2024 period.",
      call. = FALSE
    )
  }

  if (any(table$`Final Confirmed` < 0, na.rm = TRUE)) {
    stop("PAHO CSV contains a negative case value.", call. = FALSE)
  }

  latest_year <- max(table$`Year of Year`, na.rm = TRUE)
  latest <- table |>
    filter(`Year of Year` == latest_year, Country %in% PAHO_EXPECTED_COUNTRIES)
  if (nrow(latest) != length(PAHO_EXPECTED_COUNTRIES) ||
      any(is.na(latest$`Final Confirmed`))) {
    stop(
      "PAHO's latest year is incomplete for the expected countries.",
      call. = FALSE
    )
  }

  invisible(table)
}

find_browser <- function() {
  candidates <- unique(c(
    Sys.getenv("PAHO_BROWSER", unset = ""),
    Sys.getenv("CHROMOTE_CHROME", unset = ""),
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"
  ))
  candidates <- candidates[nzchar(candidates) & file.exists(candidates)]
  if (!length(candidates)) {
    stop(
      "Microsoft Edge or Google Chrome was not found. Set PAHO_BROWSER to its executable path.",
      call. = FALSE
    )
  }
  candidates[[1]]
}

runtime_value <- function(session, javascript, await_promise = FALSE) {
  result <- session$Runtime$evaluate(
    javascript,
    awaitPromise = await_promise,
    returnByValue = TRUE
  )$result
  if (!is.null(result$exceptionDetails)) {
    stop("Browser JavaScript failed.", call. = FALSE)
  }
  result$value
}

wait_until <- function(session, test, label, timeout = 90) {
  deadline <- Sys.time() + timeout
  repeat {
    value <- try(test(), silent = TRUE)
    if (!inherits(value, "try-error") && isTRUE(value)) return(invisible(TRUE))
    if (Sys.time() >= deadline) {
      stop("Timed out waiting for ", label, ".", call. = FALSE)
    }
    # A CDP call pumps chromote's event loop; Sys.sleep() alone does not.
    runtime_value(session, "Date.now()")
    Sys.sleep(0.25)
  }
}

wait_for_selector <- function(session, selector, label = selector, timeout = 90) {
  encoded <- toJSON(selector, auto_unbox = TRUE)
  wait_until(
    session,
    function() isTRUE(runtime_value(
      session,
      sprintf("Boolean(document.querySelector(%s))", encoded)
    )),
    label,
    timeout
  )
}

click_selector <- function(session, selector) {
  encoded <- toJSON(selector, auto_unbox = TRUE)
  point_json <- runtime_value(
    session,
    sprintf(
      paste0(
        "(function(){const e=document.querySelector(%s);",
        "if(!e)return '';e.scrollIntoView({block:'center',inline:'center'});",
        "const r=e.getBoundingClientRect();",
        "return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2});})()"
      ),
      encoded
    )
  )
  if (!nzchar(point_json %||% "")) {
    stop("Browser element not found: ", selector, call. = FALSE)
  }
  point <- fromJSON(point_json)
  session$Input$dispatchMouseEvent(
    type = "mouseMoved", x = point$x, y = point$y
  )
  session$Input$dispatchMouseEvent(
    type = "mousePressed", x = point$x, y = point$y,
    button = "left", clickCount = 1
  )
  session$Input$dispatchMouseEvent(
    type = "mouseReleased", x = point$x, y = point$y,
    button = "left", clickCount = 1
  )
  invisible(TRUE)
}

fetch_authenticated_file <- function(session, url) {
  javascript <- sprintf(
    paste0(
      "(async function(){",
      "const r=await fetch(%s,{credentials:'include'});",
      "const b=new Uint8Array(await r.arrayBuffer());",
      "let s='';const n=32768;",
      "for(let i=0;i<b.length;i+=n){",
      "s+=String.fromCharCode.apply(null,b.subarray(i,i+n));}",
      "return {status:r.status,type:r.headers.get('content-type'),data:btoa(s)};",
      "})()"
    ),
    toJSON(url, auto_unbox = TRUE)
  )
  runtime_value(session, javascript, await_promise = TRUE)
}

download_pdf_snapshot <- function(output_path, screenshot_output = "") {
  dashboard_url <- get_trusted_dashboard_url()
  browser_profile <- tempfile("paho-browser-")
  dir.create(browser_profile)

  chrome <- Chrome$new(
    path = find_browser(),
    args = c(
      get_chrome_args(),
      paste0("--user-data-dir=", normalizePath(browser_profile, winslash = "/"))
    )
  )
  browser <- Chromote$new(browser = chrome)
  session <- ChromoteSession$new(parent = browser)
  on.exit(try(session$close(), silent = TRUE), add = TRUE)
  on.exit(try(browser$close(), silent = TRUE), add = TRUE)
  on.exit(unlink(browser_profile, recursive = TRUE, force = TRUE), add = TRUE)

  download_event <- new.env(parent = emptyenv())
  session$Browser$downloadWillBegin(function(params) {
    download_event$details <- params
  })
  download_directory <- tempfile("paho-download-")
  dir.create(download_directory)
  on.exit(unlink(download_directory, recursive = TRUE, force = TRUE), add = TRUE)
  session$Browser$setDownloadBehavior(
    behavior = "allow",
    downloadPath = normalizePath(download_directory, winslash = "/"),
    eventsEnabled = TRUE
  )

  session$Page$navigate(dashboard_url)
  wait_for_selector(
    session,
    "#tableauTabbedNavigation_tab_2",
    "PAHO Tableau Tab 2",
    timeout = 120
  )
  click_selector(session, "#tableauTabbedNavigation_tab_2")
  wait_until(
    session,
    function() {
      text <- runtime_value(session, "document.body.innerText") %||% ""
      str_detect(text, fixed("Malaria cases in the Americas Region")) &&
        str_detect(text, fixed("2024"))
    },
    "the PAHO total-cases table",
    timeout = 120
  )

  wait_for_selector(
    session,
    "#download-ToolbarButton",
    "the Tableau Download toolbar button",
    timeout = 120
  )
  click_selector(session, "#download-ToolbarButton")
  wait_for_selector(
    session,
    "[data-tb-test-id='DownloadPdf-Button']",
    "the Tableau PDF menu item"
  )
  click_selector(session, "[data-tb-test-id='DownloadPdf-Button']")
  wait_for_selector(
    session,
    "[data-tb-test-id='export-pdf-export-Button']",
    "the Tableau PDF export dialog"
  )
  click_selector(session, "[data-tb-test-id='export-pdf-export-Button']")

  wait_until(
    session,
    function() exists("details", envir = download_event, inherits = FALSE),
    "the generated Tableau PDF URL",
    timeout = 90
  )
  fetched <- fetch_authenticated_file(session, download_event$details$url)
  if (!identical(as.integer(fetched$status), 200L)) {
    stop(
      "PAHO PDF file request returned HTTP ", fetched$status, ".",
      call. = FALSE
    )
  }

  pdf_raw <- base64_dec(fetched$data)
  if (length(pdf_raw) < 20000 ||
      !identical(rawToChar(head(pdf_raw, 5)), "%PDF-")) {
    stop("PAHO export was not a valid PDF file.", call. = FALSE)
  }

  temporary_pdf <- tempfile(fileext = ".pdf")
  on.exit(unlink(temporary_pdf, force = TRUE), add = TRUE)
  writeBin(pdf_raw, temporary_pdf)
  info <- pdf_info(temporary_pdf)
  if (is.null(info$pages) || info$pages < 1) {
    stop("PAHO PDF contains no pages.", call. = FALSE)
  }

  if (nzchar(screenshot_output)) {
    ensure_parent_directory(screenshot_output)
    session$screenshot(screenshot_output)
    message("Wrote PAHO browser screenshot to ", screenshot_output)
  }

  ensure_parent_directory(output_path)
  if (!file.copy(temporary_pdf, output_path, overwrite = TRUE)) {
    stop("Could not write PAHO PDF to ", output_path, ".", call. = FALSE)
  }
  message(
    "Wrote PAHO PDF snapshot to ", output_path,
    " (", format(length(pdf_raw), big.mark = ","), " bytes)"
  )
  invisible(output_path)
}

prepare_raw_import <- function(table, retrieved_at) {
  table |>
    transmute(
      `Repository Country` = if_else(Country == "All", "", Country),
      `PAHO Country` = Country,
      Year = as.integer(`Year of Year`),
      `Total Malaria Cases` = as.numeric(`Final Confirmed`),
      `Metric Scope` = PAHO_METRIC_SCOPE,
      `Snapshot Retrieved At UTC` = retrieved_at,
      `Source Page` = PAHO_SOURCE_PAGE
    ) |>
    arrange(`PAHO Country` == "All", `PAHO Country`, Year)
}

prepare_latest_review <- function(raw_import) {
  latest_year <- max(raw_import$Year, na.rm = TRUE)
  raw_import |>
    filter(
      Year == latest_year,
      `PAHO Country` != "All"
    ) |>
    transmute(
      `Repository Country`,
      `PAHO Country`,
      `Latest Available Year` = Year,
      `Total Malaria Cases`,
      `Metric Scope`,
      `Repository Use` = paste0(
        "Review only - do not overwrite P. vivax case numbers; ",
        "this PAHO metric includes all malaria species"
      ),
      `Snapshot Retrieved At UTC`,
      `Source Page`
    ) |>
    arrange(`Repository Country`)
}

write_local_csv <- function(data, path, label) {
  if (!nzchar(path)) return(invisible(NULL))
  ensure_parent_directory(path)
  write_excel_csv(data, path, na = "")
  message("Wrote ", label, " to ", path)
}

main <- function() {
  options <- parse_args(commandArgs(trailingOnly = TRUE))

  message("Downloading and validating PAHO Tableau Tab 2 CSV...")
  source_table <- download_source_csv()
  validate_source_table(source_table)
  retrieved_at <- format(Sys.time(), tz = "UTC", usetz = TRUE)

  raw_import <- prepare_raw_import(source_table, retrieved_at)
  review <- prepare_latest_review(raw_import)
  write_local_csv(raw_import, options$output, "paste-ready PAHO Raw Import")
  write_local_csv(review, options$review_output, "latest PAHO total-cases review")

  if (!options$skip_pdf) {
    message("Generating the PAHO Tableau Tab 2 PDF snapshot...")
    download_pdf_snapshot(options$pdf_output, options$screenshot_output)
  } else {
    message("Skipped PDF export because --skip-pdf was supplied.")
  }

  message(
    "Local PAHO extraction complete. No Google Sheet or repository dataset was modified."
  )
  message(
    "Important: PAHO Tab 2 reports total malaria cases across all species, not P. vivax cases."
  )
}

tryCatch(
  main(),
  error = function(error) {
    message("PAHO sync failed: ", conditionMessage(error))
    quit(status = 1)
  }
)
