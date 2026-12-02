#!/usr/bin/env Rscript

suppressPackageStartupMessages({
  library(dplyr)
  library(readr)
  library(stringr)
})

char_input <- "data/char data for prototype_prod sheet_11-11-26.csv"
case_input <- "data/case data for prototype_prod sheet_11-11-26.csv"

char_output <- "data/char_data_with_record_ids_11-11-26.csv"
case_output <- "data/case_data_with_record_ids_11-11-26.csv"
crosswalk_output <- "data/record_id_crosswalk_11-11-26.csv"

read_source_csv <- function(path) {
  if (!file.exists(path)) {
    stop("Input file not found: ", path, call. = FALSE)
  }

  read_csv(
    path,
    show_col_types = FALSE,
    name_repair = "minimal",
    locale = locale(encoding = "Windows-1252")
  )
}

id_slug <- function(value) {
  slug <- iconv(value, from = "UTF-8", to = "ASCII//TRANSLIT")
  slug <- toupper(slug)
  slug <- str_replace_all(slug, "[^A-Z0-9]+", "-")
  str_replace_all(slug, "(^-+|-+$)", "")
}

validate_ids <- function(data, dataset_name) {
  if (any(is.na(data$`Record ID`) | data$`Record ID` == "")) {
    stop(dataset_name, " contains a missing Record ID.", call. = FALSE)
  }

  duplicates <- data %>%
    count(`Record ID`, name = "rows") %>%
    filter(rows > 1)

  if (nrow(duplicates) > 0) {
    stop(
      dataset_name,
      " contains duplicate Record IDs: ",
      paste(duplicates$`Record ID`, collapse = ", "),
      call. = FALSE
    )
  }
}

char_data <- read_source_csv(char_input)
case_data <- read_source_csv(case_input)

if (!"Country" %in% names(char_data) || !"Country" %in% names(case_data)) {
  stop("Both input files must contain a Country column.", call. = FALSE)
}

if (anyDuplicated(char_data$Country)) {
  stop(
    "Characteristic Data must contain exactly one row per Country before IDs are assigned.",
    call. = FALSE
  )
}

if (anyDuplicated(case_data$Country)) {
  stop(
    paste0(
      "Case Management Country labels must be unique before IDs are assigned. ",
      "Use the full existing row label, including its G6PD scenario."
    ),
    call. = FALSE
  )
}

char_with_ids <- char_data %>%
  mutate(`Record ID` = paste0("CHAR-", id_slug(Country)), .before = 1)

case_with_ids <- case_data %>%
  mutate(`Record ID` = paste0("CASE-", id_slug(Country)), .before = 1)

validate_ids(char_with_ids, "Characteristic Data")
validate_ids(case_with_ids, "Case Management Data")

case_category <- if ("Categorization of G6PD Status Used" %in% names(case_with_ids)) {
  case_with_ids[["Categorization of G6PD Status Used"]]
} else {
  rep(NA_character_, nrow(case_with_ids))
}

case_base_country <- str_split_fixed(case_with_ids$Country, fixed(" - "), 2)[, 1]
case_base_country <- recode(
  case_base_country,
  "PNG" = "Papua New Guinea",
  "Papua New Guinea (PNG)" = "Papua New Guinea",
  "ROK" = "Republic of Korea (ROK)",
  "United Republic of Tanzania (Zanzibar)" =
    "United Republic of Tanzania (Zamzibar)"
)

unmatched_case_countries <- setdiff(unique(case_base_country), char_with_ids$Country)
if (length(unmatched_case_countries) > 0) {
  stop(
    "Case Management base-country labels do not match Characteristic Data: ",
    paste(sort(unmatched_case_countries), collapse = ", "),
    call. = FALSE
  )
}

crosswalk <- bind_rows(
  tibble(
    Dataset = "Characteristic Data",
    `Source row` = seq_len(nrow(char_with_ids)) + 1L,
    `Record ID` = char_with_ids$`Record ID`,
    Country = char_with_ids$Country,
    `Base Country` = char_with_ids$Country,
    `G6PD category` = NA_character_
  ),
  tibble(
    Dataset = "Case Management Data",
    `Source row` = seq_len(nrow(case_with_ids)) + 1L,
    `Record ID` = case_with_ids$`Record ID`,
    Country = case_with_ids$Country,
    `Base Country` = case_base_country,
    `G6PD category` = case_category
  )
)

write_excel_csv(char_with_ids, char_output, na = "")
write_excel_csv(case_with_ids, case_output, na = "")
write_excel_csv(crosswalk, crosswalk_output, na = "")

cat("Stable Record IDs generated successfully.\n")
cat("Characteristic Data:", nrow(char_with_ids), "rows ->", char_output, "\n")
cat("Case Management Data:", nrow(case_with_ids), "rows ->", case_output, "\n")
cat("Crosswalk:", nrow(crosswalk), "rows ->", crosswalk_output, "\n")
