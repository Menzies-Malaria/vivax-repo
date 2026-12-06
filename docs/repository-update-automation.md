# Repository update automation

This workflow keeps raw submissions, editorial review, production updates, and
version history separate:

```text
Google Form -> Submissions -> Change Log -> prototype data tabs -> Version History
                                  ^
                                  reviewer approves each field change
```

Each proposed field change has its own Change Log row. This makes review,
rejection, correction, rollback analysis, and public version history possible
without treating a large submission as one indivisible update.

## Safety rules

- `Submissions` is an immutable Google Forms response sink.
- A blank answer never clears existing production data.
- To remove an existing value, the reviewer must explicitly choose
  `Clear existing value` in Change Log.
- Only a row with `Review Status = Approved` and `Visibility = Public` can
  update the public prototype data tabs.
- `Record ID` and `Field Name`, not row or column positions, identify the
  production cell.
- Ambiguous G6PD records are left unapplied for manual resolution.
- `Version History` is append-only and stores both the previous and new value.
- `Submissions` and `Version History` should be protected from manual editing.

## Install the Apps Script

1. Open the shared repository spreadsheet.
2. Select **Extensions -> Apps Script**.
3. Create a script file named `RepositoryUpdateAutomation`.
4. Copy the complete contents of
   [`scripts/repository-update-automation.gs`](../scripts/repository-update-automation.gs)
   into that file and save it.
5. Confirm the prototype tab names near the top of the script. The defaults are
   `Char Data for Prototype` and `Case Data for Prototype`.
6. Run `validateRepositoryAutomation()` from Apps Script.
7. If validation passes, run `installRepositoryAutomation()` and approve the
   requested Google permissions.
8. Submit a new dummy response. It should create one or more `Pending` rows in
   Change Log.

The dummy response that existed before trigger installation can be imported by
running `processLatestSubmission()` once. The script prevents the same
Submission ID from being imported twice.

## Reviewer workflow

For every Change Log row:

1. Confirm `Dataset`, `Record ID`, `Target Record`, `Field Name`, current value,
   proposed value, source, and visibility.
2. If `Record ID` is blank, resolve the ambiguity using the stable IDs in the
   prototype dataset. Do not approve until it identifies exactly one row.
3. Add `Reviewed By` and, where useful, `Internal Notes`.
4. Select the appropriate publication checkbox.
5. Change `Review Status` to `Approved` **last**.

Approval updates the target cell, appends the before-and-after values to Version
History, and sets `Apply Status` to `Applied`. If validation fails, the data cell
is not changed and `Error Message` explains the problem.

## Public version-history feeds

The public feed tabs should query `Version History`, not `Change Log`. This
ensures that the website displays only changes that were actually applied.

For the production feed:

```gs
=QUERY(
  'Version History'!A:V,
  "select B,E,M,T,R,I,O,P
   where S = 'Public'
   and U = true
   order by T desc",
  1
)
```

For the prototype feed:

```gs
=QUERY(
  'Version History'!A:V,
  "select B,E,M,T,R,I,O,P
   where S = 'Public'
   and V = true
   order by T desc",
  1
)
```

The resulting eight columns are, in order: Change ID, Country, Effective Date,
Published Date, Public Summary, Field Name, Source Type, and Public Source Link.

## Local APLMA import boundary

[`scripts/sync_aplma_raw_import.R`](../scripts/sync_aplma_raw_import.R) is a
local extraction and review tool. It has no Google credentials and never edits
a Google Sheet or production dataset. Run:

```powershell
Rscript scripts/sync_aplma_raw_import.R
```

It creates two gitignored local files:

- `data/aplma_raw_import_latest.csv` — paste-ready content for the
  `APLMA Raw Import` tab.
- `data/aplma_2024_cases_review.csv` — current-versus-proposed values for human
  review before updating the prototype.

`APLMA Raw Import` should connect to `2024 Case Numbers` in
`Char Data for Prototype` through a Google Sheet lookup formula. The Apps Script
therefore blocks Change Log approval from overwriting `2024 Case Numbers`.
Case Management Data is never updated from APLMA.

## Local PAHO import boundary

[`scripts/sync_paho_raw_import.R`](../scripts/sync_paho_raw_import.R) provides
the equivalent local review workflow for PAHO's public Malaria Indicators
Tableau dashboard. Run:

```powershell
Rscript scripts/sync_paho_raw_import.R
```

The script obtains a fresh PAHO trusted Tableau session, selects
`2. Total cases Table`, automatically generates the dashboard's PDF export,
and downloads the companion CSV through a separate authenticated Tableau
session. It validates the expected countries, country-year keys, year range,
latest-year completeness, non-negative values, PDF signature, and PDF page
count before retaining any output.

It creates three gitignored local files:

- `data/paho_raw_import_latest.csv` - all available country-year values in a
  paste-ready format for a separate `PAHO Raw Import` Google Sheet tab.
- `data/paho_latest_total_cases_review.csv` - the latest available value for
  each of the 16 represented countries, with an explicit metric warning.
- `data/paho_total_cases_latest.pdf` - the exact PAHO Tab 2 PDF snapshot used
  for human review and provenance.

For a faster CSV-only diagnostic run, use:

```powershell
Rscript scripts/sync_paho_raw_import.R --skip-pdf
```

Microsoft Edge or Google Chrome must be installed. If neither is in its usual
Windows location, set the `PAHO_BROWSER` environment variable to the browser
executable before running the script.

PAHO Tab 2 reports **total confirmed malaria cases across all species**. These
values are not interchangeable with P. vivax case counts and must not
overwrite `2023 Case Numbers`, `2024 Case Numbers`, or `2025 Case Numbers` in
Characteristic Data. The PAHO outputs therefore remain review-only until a
separate repository field and an approved Google Sheet mapping are defined.
Like the APLMA tool, this script contains no Google credentials and never edits
a Google Sheet, repository production dataset, or deployed website.
