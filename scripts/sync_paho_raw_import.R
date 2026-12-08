#!/usr/bin/env Rscript

# Extract 2024 P. vivax case counts from PAHO Malaria Indicators Tab 27 and
# write a two-column CSV for manual paste into the PAHO Raw Import sheet.
# This is deliberately local-only: it never authenticates to Google or edits a
# Google Sheet, repository dataset, or deployed website.

suppressPackageStartupMessages({
  library(chromote)
  library(dplyr)
  library(httr2)
  library(jsonlite)
  library(readr)
  library(stringr)
})

PAHO_WRAPPER_URL <- paste0(
  "https://ais.paho.org/phip/viz/",
  "malaria_surv_indicators_popup_v2.asp"
)
PAHO_TAB_SELECTOR <- "#tableauTabbedNavigation_tab_27"
PAHO_TAB_TITLE <- "Total malaria cases by species, country and year, 2024"
PAHO_EXPECTED_COUNTRIES <- c(
  "Argentina", "Belize", "Bolivia", "Brazil", "Colombia", "Costa Rica",
  "Dominican Republic", "Ecuador", "El Salvador", "French Guiana",
  "Guatemala", "Guyana", "Haiti", "Honduras", "Mexico", "Nicaragua",
  "Panama", "Paraguay", "Peru", "Suriname", "Venezuela"
)

`%||%` <- function(value, fallback) {
  if (is.null(value) || !length(value)) fallback else value
}

parse_args <- function(args) {
  options <- list(
    output = "data/paho_raw_import_latest.csv",
    screenshot_output = ""
  )

  for (arg in args) {
    if (startsWith(arg, "--output=")) {
      options$output <- sub("^--output=", "", arg)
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
      paste0(
        "Microsoft Edge or Google Chrome was not found. ",
        "Set PAHO_BROWSER to its executable path."
      ),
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

wait_until <- function(session, test, label, timeout = 120) {
  deadline <- Sys.time() + timeout
  repeat {
    value <- try(test(), silent = TRUE)
    if (!inherits(value, "try-error") && isTRUE(value)) return(invisible(TRUE))
    if (Sys.time() >= deadline) {
      stop("Timed out waiting for ", label, ".", call. = FALSE)
    }
    # A CDP command pumps chromote's event loop; Sys.sleep() alone does not.
    runtime_value(session, "Date.now()")
    Sys.sleep(0.25)
  }
}

wait_for_selector <- function(session, selector, label = selector, timeout = 120) {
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

fetch_active_sheet_csv <- function(session) {
  javascript <- paste0(
    "(async function(){",
    "const url=location.origin+location.pathname+'.csv?:showVizHome=no';",
    "const response=await fetch(url,{credentials:'include'});",
    "return JSON.stringify({",
    "status:response.status,",
    "type:response.headers.get('content-type'),",
    "text:await response.text()",
    "});",
    "})()"
  )
  result <- fromJSON(runtime_value(
    session,
    javascript,
    await_promise = TRUE
  ))

  if (!identical(as.integer(result$status), 200L)) {
    stop(
      "PAHO Tableau CSV export returned HTTP ", result$status, ".",
      call. = FALSE
    )
  }
  if (!str_detect(result$type %||% "", regex("text/csv", ignore_case = TRUE)) ||
      str_detect(result$text %||% "", regex("<html|<!doctype", ignore_case = TRUE))) {
    stop(
      "PAHO Tableau did not return a CSV file. The export interface may have changed.",
      call. = FALSE
    )
  }

  result$text
}

read_source_csv <- function(csv_text) {
  source_path <- tempfile(fileext = ".csv")
  on.exit(unlink(source_path, force = TRUE), add = TRUE)
  writeBin(charToRaw(enc2utf8(csv_text)), source_path)
  read_csv(
    source_path,
    col_types = cols(.default = col_character()),
    na = c("", "NA", "Null"),
    name_repair = "minimal",
    show_col_types = FALSE
  )
}

download_source_table <- function(screenshot_output = "") {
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
  browser$default_timeout <- 240
  session <- ChromoteSession$new(parent = browser)
  on.exit(try(session$close(), silent = TRUE), add = TRUE)
  on.exit(try(browser$close(), silent = TRUE), add = TRUE)
  on.exit(unlink(browser_profile, recursive = TRUE, force = TRUE), add = TRUE)

  session$Page$navigate(dashboard_url)
  wait_for_selector(
    session,
    PAHO_TAB_SELECTOR,
    "PAHO Tableau Tab 27",
    timeout = 180
  )
  click_selector(session, PAHO_TAB_SELECTOR)
  wait_until(
    session,
    function() {
      text <- runtime_value(session, "document.body.innerText") %||% ""
      str_detect(text, fixed(PAHO_TAB_TITLE)) &&
        str_detect(text, fixed("P. vivax")) &&
        str_detect(text, fixed("2024"))
    },
    "the PAHO 2024 species table",
    timeout = 180
  )

  active_path <- runtime_value(session, "location.pathname") %||% ""
  if (!str_detect(active_path, fixed("27_TotalCasesbySpecieYear-Table"))) {
    stop("PAHO Tab 27 did not become the active Tableau sheet.", call. = FALSE)
  }

  if (nzchar(screenshot_output)) {
    ensure_parent_directory(screenshot_output)
    session$screenshot(screenshot_output)
    message("Wrote PAHO browser screenshot to ", screenshot_output)
  }

  read_source_csv(fetch_active_sheet_csv(session))
}

validate_source_table <- function(table) {
  required <- c("Country", "Measure Names", "Measure Values")
  missing <- setdiff(required, names(table))
  if (length(missing)) {
    stop(
      "PAHO CSV is missing required columns: ",
      paste(missing, collapse = ", "),
      call. = FALSE
    )
  }

  vivax_rows <- table |>
    filter(`Measure Names` == "P. vivax")
  expected_labels <- c(PAHO_EXPECTED_COUNTRIES, "All")
  missing_labels <- setdiff(expected_labels, vivax_rows$Country)
  unexpected_labels <- setdiff(vivax_rows$Country, expected_labels)
  if (length(missing_labels) || length(unexpected_labels)) {
    details <- c(
      if (length(missing_labels)) {
        paste0("missing: ", paste(missing_labels, collapse = ", "))
      },
      if (length(unexpected_labels)) {
        paste0("unexpected: ", paste(unexpected_labels, collapse = ", "))
      }
    )
    stop(
      "PAHO P. vivax country labels changed (",
      paste(details, collapse = "; "),
      ").",
      call. = FALSE
    )
  }

  duplicate_countries <- vivax_rows |>
    count(Country) |>
    filter(n != 1)
  if (nrow(duplicate_countries)) {
    stop("PAHO CSV contains duplicate P. vivax country rows.", call. = FALSE)
  }

  values <- parse_number(
    vivax_rows$`Measure Values`,
    locale = locale(grouping_mark = ","),
    na = c("", "NA", "Null")
  )
  if (any(values < 0, na.rm = TRUE)) {
    stop("PAHO CSV contains a negative P. vivax case value.", call. = FALSE)
  }

  country_total <- sum(values[vivax_rows$Country != "All"], na.rm = TRUE)
  aggregate_total <- values[vivax_rows$Country == "All"]
  if (length(aggregate_total) != 1 || is.na(aggregate_total) ||
      country_total != aggregate_total) {
    stop(
      "PAHO's P. vivax aggregate does not match the country-level sum.",
      call. = FALSE
    )
  }

  invisible(table)
}

prepare_raw_import <- function(table) {
  table |>
    filter(`Measure Names` == "P. vivax", Country != "All") |>
    transmute(
      Country,
      `P.vivax` = parse_number(
        `Measure Values`,
        locale = locale(grouping_mark = ","),
        na = c("", "NA", "Null")
      )
    ) |>
    arrange(match(Country, PAHO_EXPECTED_COUNTRIES))
}

validate_output <- function(output) {
  if (!identical(names(output), c("Country", "P.vivax"))) {
    stop("PAHO output must contain exactly Country and P.vivax.", call. = FALSE)
  }
  if (nrow(output) != length(PAHO_EXPECTED_COUNTRIES) ||
      !setequal(output$Country, PAHO_EXPECTED_COUNTRIES)) {
    stop("PAHO output does not contain the expected 21 countries.", call. = FALSE)
  }
  if (any(is.na(output$Country)) || any(!nzchar(output$Country))) {
    stop("PAHO output contains a blank country.", call. = FALSE)
  }
  if (anyDuplicated(output$Country)) {
    stop("PAHO output contains duplicate countries.", call. = FALSE)
  }
  invisible(output)
}

write_output <- function(data, path) {
  ensure_parent_directory(path)
  write_excel_csv(data, path, na = "")
  message("Wrote paste-ready PAHO Raw Import to ", path)
}

main <- function() {
  options <- parse_args(commandArgs(trailingOnly = TRUE))

  message("Opening PAHO Tableau Tab 27 and exporting its 2024 species table...")
  source_table <- download_source_table(options$screenshot_output)
  validate_source_table(source_table)

  output <- prepare_raw_import(source_table)
  validate_output(output)
  write_output(output, options$output)

  message(
    "PAHO extraction complete: ", nrow(output),
    " country rows and exactly two columns (Country, P.vivax)."
  )
  message(
    "Blank P.vivax source values remain blank; they are not converted to zero."
  )
  message(
    "No Google Sheet, repository production dataset, or deployed website was modified."
  )
}

tryCatch(
  main(),
  error = function(error) {
    message("PAHO sync failed: ", conditionMessage(error))
    quit(status = 1)
  }
)
