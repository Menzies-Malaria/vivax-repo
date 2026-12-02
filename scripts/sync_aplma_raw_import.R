#!/usr/bin/env Rscript

# Download the public APLMA Leaders' Dashboard PDF, extract and validate its
# complete country table, and write local review files. This script is
# deliberately local-only: it never authenticates to Google, edits a Google
# Sheet, or changes repository production data.

suppressPackageStartupMessages({
  library(dplyr)
  library(pdftools)
  library(readr)
  library(stringr)
})

APLMA_PDF_URL <- paste0(
  "https://public.tableau.com/views/WIPLeadersDashboard/",
  "LeadersDashboard.pdf?:showVizHome=no"
)

EXPECTED_COUNTRIES <- c(
  "Afghanistan", "Bangladesh", "Bhutan", "Cambodia", "China", "DPR Korea",
  "India", "Indonesia", "Lao PDR", "Malaysia", "Myanmar", "Nepal",
  "Pakistan", "Papua New Guinea", "Philippines", "Republic of Korea",
  "Solomon Islands", "Sri Lanka", "Thailand", "Timor-Leste", "Vanuatu",
  "Viet Nam"
)

COLUMN_DEFINITIONS <- tibble::tribble(
  ~name, ~header_token,
  "country", "Country",
  "indigenous_cases", "Indigenous",
  "reported_deaths", "Reported",
  "total_p_falciparum_cases", "falciparum",
  "total_p_vivax_cases", "vivax",
  "total_mixed_cases", "Mixed",
  "api", "API",
  "functional_elimination_task_force", "Functional",
  "private_sector_reporting_mandatory", "Private",
  "malaria_notifiable_within_24_48h", "Legislation",
  "malaria_importation_strategies", "Strategies",
  "funding_gap_percent", "Gap",
  "domestic_funding_usd", "Domestic",
  "external_funding_global_fund_usd", "Global",
  "external_funding_other_usd", "Other"
)

parse_args <- function(args) {
  options <- list(
    output = "data/aplma_raw_import_latest.csv",
    review_output = "data/aplma_2024_cases_review.csv",
    characteristic = "",
    snapshot_input = "",
    inspect = FALSE,
    dry_run = FALSE
  )

  for (arg in args) {
    if (identical(arg, "--dry-run")) options$dry_run <- TRUE
    if (identical(arg, "--inspect")) options$inspect <- TRUE
    if (startsWith(arg, "--output=")) {
      options$output <- sub("^--output=", "", arg)
    }
    if (startsWith(arg, "--review-output=")) {
      options$review_output <- sub("^--review-output=", "", arg)
    }
    if (startsWith(arg, "--characteristic=")) {
      options$characteristic <- sub("^--characteristic=", "", arg)
    }
    if (startsWith(arg, "--snapshot-input=")) {
      options$snapshot_input <- sub("^--snapshot-input=", "", arg)
    }
  }

  options
}

collapse_words <- function(words) {
  if (!nrow(words)) return(NA_character_)
  words |>
    arrange(y, x) |>
    pull(text) |>
    paste(collapse = " ") |>
    str_squish()
}

header_centres <- function(words, table_header_y) {
  header <- words |>
    filter(y >= table_header_y - 8, y <= table_header_y + 55)

  find_token_centre <- function(token, occurrence = "last") {
    hits <- header |>
      filter(str_detect(text, regex(paste0("^", token, "$"), ignore_case = TRUE))) |>
      arrange(x)

    if (!nrow(hits)) {
      stop("APLMA table header token not found: ", token, call. = FALSE)
    }

    hit <- if (identical(occurrence, "first")) hits[1, ] else hits[nrow(hits), ]
    hit$x + hit$width / 2
  }

  centres <- c(
    find_token_centre("Country", "first"),
    find_token_centre("Indigenous", "first"),
    find_token_centre("Reported", "last"),
    find_token_centre("falciparum", "first"),
    find_token_centre("vivax", "first"),
    find_token_centre("Mixed", "first"),
    find_token_centre("API", "last"),
    find_token_centre("Functional", "first"),
    find_token_centre("Private", "first"),
    find_token_centre("Legislation", "last"),
    find_token_centre("Strategies", "last"),
    find_token_centre("Gap", "last"),
    find_token_centre("Domestic", "last"),
    find_token_centre("Global", "last"),
    find_token_centre("Other", "last")
  )

  if (is.unsorted(centres, strictly = TRUE)) {
    stop(
      "APLMA table columns are no longer in the expected left-to-right order.",
      call. = FALSE
    )
  }

  centres
}

column_boundaries <- function(centres) {
  midpoints <- (head(centres, -1) + tail(centres, -1)) / 2
  c(-Inf, midpoints, Inf)
}

extract_metadata <- function(pdf_text_pages) {
  text <- paste(pdf_text_pages, collapse = "\n")

  first_year <- function(pattern) {
    match <- str_match(text, regex(pattern, ignore_case = TRUE))[, 2]
    match <- match[!is.na(match)]
    if (length(match)) as.integer(match[[1]]) else NA_integer_
  }

  dashboard_edition <- first_year("MALARIA DASHBOARD\\s*([0-9]{4})")
  wmr_year <- first_year("World Malaria Report\\s*([0-9]{4})")
  nmp_year <- first_year("National Malaria Programs\\s*([0-9]{4})")

  tibble(
    dashboard_edition = dashboard_edition,
    world_malaria_report_year = wmr_year,
    case_reporting_year = ifelse(is.na(wmr_year), NA_integer_, wmr_year - 1L),
    case_reporting_year_status = ifelse(
      is.na(wmr_year),
      NA_character_,
      "Inferred from World Malaria Report publication year minus one"
    ),
    policy_collection_year = nmp_year
  )
}

extract_country_table <- function(pdf_path, inspect = FALSE) {
  pages <- pdf_data(pdf_path)
  if (!length(pages)) stop("The APLMA PDF contains no readable pages.", call. = FALSE)

  words <- bind_rows(pages, .id = "page") |>
    mutate(page = as.integer(page))

  header_hit <- words |>
    filter(text == "Indigenous") |>
    arrange(desc(y)) |>
    slice_head(n = 1)

  if (!nrow(header_hit)) {
    stop("Could not locate the APLMA country-table header.", call. = FALSE)
  }

  table_page <- header_hit$page[[1]]
  table_header_y <- header_hit$y[[1]]
  page_words <- words |>
    filter(page == table_page)

  centres <- header_centres(page_words, table_header_y)
  boundaries <- column_boundaries(centres)

  if (inspect) {
    print(tibble(column = COLUMN_DEFINITIONS$name, centre_x = centres))
  }

  # Every country has an Indigenous Cases value, including zero. These values
  # provide one stable vertical anchor per row even when a country name wraps.
  indigenous_words <- page_words |>
    filter(
      y > table_header_y + 10,
      x + width / 2 > boundaries[[2]],
      x + width / 2 <= boundaries[[3]],
      str_detect(text, "^[0-9][0-9,]*$")
    ) |>
    arrange(y)

  if (inspect) {
    print(indigenous_words |> select(x, y, width, text), n = Inf)
    print(
      page_words |>
        filter(y > table_header_y + 25, y < table_header_y + 100, x < boundaries[[4]]) |>
        arrange(y, x) |>
        select(x, y, width, text),
      n = Inf
    )
  }

  row_y <- indigenous_words$y
  row_y <- row_y[c(TRUE, diff(row_y) > 2)]

  if (length(row_y) != length(EXPECTED_COUNTRIES)) {
    stop(
      "Expected ", length(EXPECTED_COUNTRIES),
      " APLMA country rows but found ", length(row_y),
      ". The Tableau layout or table content may have changed.",
      call. = FALSE
    )
  }

  half_row_gap <- median(diff(row_y)) / 2
  row_edges <- c(
    row_y[[1]] - half_row_gap,
    (head(row_y, -1) + tail(row_y, -1)) / 2,
    row_y[[length(row_y)]] + half_row_gap
  )

  rows <- lapply(seq_along(row_y), function(i) {
    row_words <- page_words |>
      filter(y > row_edges[[i]], y <= row_edges[[i + 1]]) |>
      mutate(column_index = findInterval(x + width / 2, boundaries)) |>
      filter(column_index >= 1, column_index <= nrow(COLUMN_DEFINITIONS))

    values <- vapply(
      seq_len(nrow(COLUMN_DEFINITIONS)),
      function(index) {
        collapse_words(filter(row_words, .data$column_index == index))
      },
      character(1)
    )

    as.list(setNames(values, COLUMN_DEFINITIONS$name))
  })

  result <- bind_rows(rows) |>
    mutate(
      country = str_squish(country),
      across(everything(), ~ na_if(str_squish(.x), ""))
    )

  # Wrapped country labels can be split across adjacent visual lines. Use the
  # dashboard's fixed country order only as a validation target and canonical
  # spelling, never to manufacture or reorder numeric values.
  observed_country_tokens <- str_replace_all(result$country, "[^A-Za-z]", "")
  expected_country_tokens <- str_replace_all(EXPECTED_COUNTRIES, "[^A-Za-z]", "")
  if (!identical(tolower(observed_country_tokens), tolower(expected_country_tokens))) {
    mismatch <- which(tolower(observed_country_tokens) != tolower(expected_country_tokens))
    stop(
      "APLMA country labels did not match the expected 22-country sequence at row(s): ",
      paste(mismatch, collapse = ", "),
      ". Observed labels: ", paste(result$country[mismatch], collapse = " | "),
      call. = FALSE
    )
  }
  result$country <- EXPECTED_COUNTRIES

  result
}

clean_numeric <- function(x, percent = FALSE) {
  value <- parse_number(x, na = c("", "NA", "Null"))
  if (percent) value / 100 else value
}

normalise_table <- function(table) {
  numeric_counts <- c(
    "indigenous_cases", "reported_deaths", "total_p_falciparum_cases",
    "total_p_vivax_cases", "total_mixed_cases", "api",
    "domestic_funding_usd", "external_funding_global_fund_usd",
    "external_funding_other_usd"
  )

  table |>
    mutate(
      across(all_of(numeric_counts), clean_numeric),
      funding_gap_percent = clean_numeric(funding_gap_percent),
      across(
        c(
          functional_elimination_task_force,
          private_sector_reporting_mandatory,
          malaria_notifiable_within_24_48h,
          malaria_importation_strategies
        ),
        ~ na_if(str_to_title(.x), "Null")
      )
    )
}

validate_table <- function(table) {
  if (nrow(table) != length(EXPECTED_COUNTRIES)) {
    stop("APLMA validation failed: unexpected country count.", call. = FALSE)
  }

  if (anyDuplicated(table$country)) {
    stop("APLMA validation failed: duplicate countries detected.", call. = FALSE)
  }

  if (!identical(table$country, EXPECTED_COUNTRIES)) {
    stop("APLMA validation failed: country sequence changed.", call. = FALSE)
  }

  if (any(is.na(table$indigenous_cases))) {
    stop("APLMA validation failed: missing Indigenous Cases values.", call. = FALSE)
  }

  nonnegative_columns <- c(
    "indigenous_cases", "reported_deaths", "total_p_falciparum_cases",
    "total_p_vivax_cases", "total_mixed_cases", "api"
  )
  if (any(vapply(table[nonnegative_columns], function(x) any(x < 0, na.rm = TRUE), logical(1)))) {
    stop("APLMA validation failed: negative epidemiological value detected.", call. = FALSE)
  }

  invisible(table)
}

canonical_aplma_country <- function(country) {
  recode(
    country,
    "DPR Korea" = "North Korea (DPRK)",
    "Republic of Korea" = "Republic of Korea (ROK)",
    "Viet Nam" = "Vietnam"
  )
}

validate_snapshot <- function(snapshot) {
  required <- c(
    "snapshot_retrieved_at_utc", "source_url", "dashboard_edition",
    "world_malaria_report_year", "case_reporting_year",
    "case_reporting_year_status", "policy_collection_year", "country",
    "indigenous_cases", "reported_deaths", "total_p_falciparum_cases",
    "total_p_vivax_cases", "total_mixed_cases", "api",
    "functional_elimination_task_force",
    "private_sector_reporting_mandatory",
    "malaria_notifiable_within_24_48h",
    "malaria_importation_strategies", "funding_gap_percent",
    "domestic_funding_usd", "external_funding_global_fund_usd",
    "external_funding_other_usd"
  )
  missing <- setdiff(required, names(snapshot))
  if (length(missing)) {
    stop(
      "APLMA snapshot is missing required fields: ",
      paste(missing, collapse = ", "),
      call. = FALSE
    )
  }
  validate_table(snapshot)

  reporting_years <- unique(snapshot$case_reporting_year)
  if (length(reporting_years) != 1L || reporting_years != 2024) {
    stop(
      "Expected one APLMA case-reporting year equal to 2024; found: ",
      paste(reporting_years, collapse = ", "),
      call. = FALSE
    )
  }
  if (any(is.na(snapshot$total_p_vivax_cases))) {
    stop("APLMA snapshot contains missing P. vivax case values.", call. = FALSE)
  }

  invisible(snapshot)
}

prepare_raw_import <- function(snapshot) {
  snapshot |>
    transmute(
      `Repository Country` = canonical_aplma_country(country),
      `APLMA Country` = country,
      `2024 Case Numbers` = as.integer(total_p_vivax_cases),
      `Case Reporting Year` = as.integer(case_reporting_year),
      `Dashboard Edition` = as.integer(dashboard_edition),
      `World Malaria Report Year` = as.integer(world_malaria_report_year),
      `Case Reporting Year Status` = case_reporting_year_status,
      `Policy Collection Year` = as.integer(policy_collection_year),
      `Snapshot Retrieved At UTC` = snapshot_retrieved_at_utc,
      `Source URL` = source_url,
      `Indigenous Cases` = indigenous_cases,
      `Reported Deaths` = reported_deaths,
      `Total P. falciparum Cases` = total_p_falciparum_cases,
      `Total P. vivax Cases` = total_p_vivax_cases,
      `Total Mixed Cases` = total_mixed_cases,
      API = api,
      `Functional Elimination Task Force` = functional_elimination_task_force,
      `Private-sector Reporting Mandatory` = private_sector_reporting_mandatory,
      `Malaria Notifiable Within 24-48 Hours` = malaria_notifiable_within_24_48h,
      `Malaria Importation Strategies` = malaria_importation_strategies,
      `Funding Gap Percent` = funding_gap_percent,
      `Domestic Funding USD` = domestic_funding_usd,
      `External Funding - Global Fund USD` = external_funding_global_fund_usd,
      `External Funding - Other USD` = external_funding_other_usd
    )
}

latest_characteristic_snapshot <- function() {
  candidates <- unique(c(
    Sys.glob("data/char_data_with_record_ids_*.csv"),
    Sys.glob("data/char data for prototype_prod sheet_*.csv"),
    Sys.glob("data/characteristics_latest_*.csv"),
    Sys.glob("data/characteristic_data.csv")
  ))
  candidates <- candidates[file.exists(candidates)]
  if (!length(candidates)) return("")
  candidates[[which.max(file.info(candidates)$mtime)]]
}

read_characteristic_snapshot <- function(path) {
  read_csv(
    path,
    col_types = cols(.default = col_character()),
    na = character(),
    show_col_types = FALSE,
    name_repair = "minimal",
    locale = locale(encoding = "UTF-8")
  )
}

prepare_case_review <- function(raw_import, characteristic_path = "") {
  if (!nzchar(characteristic_path)) {
    characteristic_path <- latest_characteristic_snapshot()
  }

  current <- tibble(
    `Repository Country` = character(),
    `Current 2024 Case Numbers` = character()
  )
  if (nzchar(characteristic_path)) {
    characteristic <- read_characteristic_snapshot(characteristic_path)
    if (!"Country" %in% names(characteristic)) {
      stop(
        "Characteristic snapshot is missing Country: ", characteristic_path,
        call. = FALSE
      )
    }
    current_value <- if ("2024 Case Numbers" %in% names(characteristic)) {
      characteristic[["2024 Case Numbers"]]
    } else {
      rep("", nrow(characteristic))
    }
    current <- tibble(
      `Repository Country` = characteristic$Country,
      `Current 2024 Case Numbers` = current_value
    )
  }

  raw_import |>
    select(
      `Repository Country`, `APLMA Country`, `2024 Case Numbers`,
      `Case Reporting Year`, `Snapshot Retrieved At UTC`, `Source URL`
    ) |>
    left_join(current, by = "Repository Country") |>
    mutate(
      `Current 2024 Case Numbers` = coalesce(`Current 2024 Case Numbers`, ""),
      current_numeric = suppressWarnings(parse_number(`Current 2024 Case Numbers`)),
      proposed_numeric = as.numeric(`2024 Case Numbers`),
      Difference = if_else(
        is.na(current_numeric),
        NA_real_,
        proposed_numeric - current_numeric
      ),
      `Review Status` = case_when(
        !nzchar(str_squish(`Current 2024 Case Numbers`)) ~ "New APLMA value",
        !is.na(current_numeric) & current_numeric == proposed_numeric ~ "Unchanged",
        TRUE ~ "Changed - review required"
      )
    ) |>
    select(
      `Repository Country`, `APLMA Country`,
      `Current 2024 Case Numbers`, `2024 Case Numbers`, Difference,
      `Review Status`, `Case Reporting Year`,
      `Snapshot Retrieved At UTC`, `Source URL`
    )
}

write_local_csv <- function(data, path, label) {
  if (!nzchar(path)) return(invisible(NULL))
  directory <- dirname(path)
  if (!dir.exists(directory)) {
    dir.create(directory, recursive = TRUE, showWarnings = FALSE)
  }
  write_excel_csv(data, path, na = "")
  message("Wrote ", label, " to ", path)
}

main <- function() {
  options <- parse_args(commandArgs(trailingOnly = TRUE))
  if (nzchar(options$snapshot_input)) {
    message("Reading existing APLMA snapshot from ", options$snapshot_input)
    snapshot <- read_csv(
      options$snapshot_input,
      show_col_types = FALSE,
      name_repair = "minimal"
    )
  } else {
    pdf_path <- tempfile(fileext = ".pdf")
    on.exit(unlink(pdf_path), add = TRUE)

    message("Downloading the latest APLMA Tableau PDF snapshot...")
    download.file(APLMA_PDF_URL, pdf_path, mode = "wb", quiet = TRUE)

    metadata <- extract_metadata(pdf_text(pdf_path))
    table <- extract_country_table(pdf_path, inspect = options$inspect) |>
      normalise_table()
    validate_table(table)

    retrieved_at <- format(Sys.time(), tz = "UTC", usetz = TRUE)
    snapshot <- bind_cols(
      tibble(
        snapshot_retrieved_at_utc = rep(retrieved_at, nrow(table)),
        source_url = rep(APLMA_PDF_URL, nrow(table))
      ),
      metadata[rep(1, nrow(table)), ],
      table
    )
  }

  validate_snapshot(snapshot)
  raw_import <- prepare_raw_import(snapshot)
  review <- prepare_case_review(raw_import, options$characteristic)

  write_local_csv(raw_import, options$output, "paste-ready APLMA Raw Import")
  write_local_csv(review, options$review_output, "2024 case-number review")

  if (options$dry_run) {
    message("--dry-run is retained for compatibility; this script is now always local-only.")
  }
  message(
    "Local extraction complete. No Google Sheet or production dataset was modified."
  )
}

tryCatch(
  main(),
  error = function(error) {
    message("APLMA sync failed: ", conditionMessage(error))
    quit(status = 1)
  }
)
