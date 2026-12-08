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
- Only a row with `Review Status = Approved` and
  `Publication Permission = Public display permitted` can update the public
  prototype data tabs.
- Approval is rejected and returned to `Pending` when required review fields
  are incomplete or the prototype publication checkbox has not been selected.
- `Publish on Production Website` is blocked while the automation writes only
  to the prototype datasets. Production publication must not be enabled until
  a separate production-data apply path has been implemented and tested.
- `Record ID` and `Field Name`, not row or column positions, identify the
  production cell.
- Ambiguous G6PD records are left unapplied for manual resolution.
- `Version History` is append-only and stores both the previous and new value.
- An existing Version History `Change ID` prevents the same data change from
  being applied twice, even if a Change Log status is edited accidentally.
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

When replacing an already installed script with a newer version, save the
complete file and run `validateRepositoryAutomation()` again. Existing
installable triggers automatically use the saved code, so
`installRepositoryAutomation()` only needs to be rerun when the triggers are
missing or need to be recreated.

## Review-schema migration

The current review schema separates permission to display information from the
website on which an allowed change is released. `Publication Permission` is a
permission/consent decision; the two website checkboxes are release
destinations. The prototype is a public testing environment, not an
access-controlled partner portal.

Before installing this version over an older script, duplicate `Change Log`
and `Version History` as dated backup tabs. Do not merely paste new header
labels over the existing columns: move the complete columns so their existing
values remain associated with the correct header.

`Change Log` must contain exactly these 26 columns in this order:

| Column | Header |
|---|---|
| A | Submission ID |
| B | Change ID |
| C | Submission Timestamp |
| D | Country |
| E | Dataset |
| F | Record ID |
| G | Target Record |
| H | Field Name |
| I | Change Action |
| J | Current Value |
| K | Proposed Value |
| L | Effective Date |
| M | Public Summary |
| N | Source Type |
| O | Public Source Link |
| P | Publication Permission |
| Q | Internal Notes |
| R | Published Date |
| S | Publish on Production Website |
| T | Publish on Prototype Website |
| U | Reviewer Name |
| V | Review Status |
| W | Reviewed At |
| X | Apply Status |
| Y | Applied At |
| Z | Error Message |

In `Version History`, retain the existing 22-column order but rename
`Reviewed By` to `Reviewer Name` and `Visibility` to
`Publication Permission`. Convert existing permission values in both tabs:

- `Public` -> `Public display permitted`
- `Internal` or `Partner-only` -> `Internal only`

Configure `Publication Permission` with the exact dropdown choices
`Public display permitted` and `Internal only`. `Review Status` remains the
last reviewer-entered field; `Reviewed At`, `Apply Status`, `Applied At`, and
`Error Message` are system outputs.

## Reviewer workflow

For every Change Log row:

1. Confirm `Dataset`, `Record ID`, `Target Record`, `Field Name`, current value,
   proposed value, source, and publication permission.
2. If `Record ID` is blank, resolve the ambiguity using the stable IDs in the
   prototype dataset. Do not approve until it identifies exactly one row.
3. Complete `Public Summary`, select an exact supported `Source Type`, and add
   `Reviewer Name`.
4. Keep `Internal Notes` optional for an ordinary approval. It is required for
   a rejection, clarification request, or an `Internal only` record, and is
   strongly recommended for tests, rollbacks, and exceptional decisions.
5. During the prototype pilot, leave `Publish on Production Website` unticked
   and tick `Publish on Prototype Website`.
6. Change `Review Status` to `Approved` **last**.

`Internal only` rows are retained for review but cannot overwrite either
public website dataset. Do not select a website destination for them. A
rejection or clarification request is recorded only when both `Reviewer Name`
and `Internal Notes` have been supplied.

Approval updates the target cell, appends the before-and-after values to Version
History, and sets `Apply Status` to `Applied`. If validation fails, the data cell
is not changed, `Review Status` returns to `Pending`, and `Error Message`
explains the problem. Reviewers must not type values into `Apply Status`.

### After a row is applied

The substantive fields of an applied row are locked logically by the edit
trigger. Editing the country, target, field name, action, current value, or
proposed value is reverted. A substantive correction must be represented by a
new Change Log row so the audit trail remains complete.

The following publication metadata may be corrected one cell at a time after
application:

- `Effective Date`
- `Public Summary`
- `Source Type`
- `Public Source Link`
- `Reviewer Name`
- `Published Date`
- either publication checkbox

Those edits update the existing matching Version History row and never reapply
the dataset value. `Internal Notes` may also be edited, but remain internal and
are not copied to Version History. Production publication remains blocked
during the prototype pilot.

For additional spreadsheet protection, protect the formula/system-managed
columns (`Submission ID`, `Change ID`, `Submission Timestamp`, `Current Value`,
`Reviewed At`, `Apply Status`, `Applied At`, and `Error Message`) from routine
reviewer editing.

## Pre-pilot safeguard test

Before using real submissions:

1. Back up the affected prototype country rows as values in a clearly labelled
   pre-pilot backup tab.
2. Attempt approval with `Reviewer Name` blank. The row must return to `Pending`,
   remain `Not Applied`, and explain the missing field in `Error Message`.
3. Complete the metadata but leave prototype publication unticked. Approval
   must again be rejected without changing the dataset.
4. Complete all review fields, tick prototype publication, and approve. Confirm
   the target value changes once and exactly one Version History row appears.
5. Attempt to edit a substantive field on the applied row. The edit must be
   reverted and the dataset must remain unchanged.
6. Edit `Public Summary` or the prototype publication checkbox. Confirm the
   same Version History row is updated and no second history row is created.
7. Restore the pre-pilot source values and remove or archive all dummy history
   records before the official Version History start date.

## Public version-history feeds

The public feed tabs should query `Version History`, not `Change Log`. This
ensures that the website displays only changes that were actually applied.

For the production feed:

```gs
=QUERY(
  'Version History'!A:V,
  "select B,E,M,T,R,I,O,P
   where S = 'Public display permitted'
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
   where S = 'Public display permitted'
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
the equivalent local import workflow for PAHO's public Malaria Indicators
Tableau dashboard. Run:

```powershell
Rscript scripts/sync_paho_raw_import.R
```

The script obtains a fresh PAHO trusted Tableau session, opens Tab 27
(`Total malaria cases by species, country and year, 2024`), and downloads the
active worksheet's CSV through that authenticated browser session. It keeps
only the `P. vivax` measure, excludes PAHO's `All` aggregate row, and writes
exactly two columns: `Country` and `P.vivax`.

It creates one gitignored local file:

- `data/paho_raw_import_latest.csv` - the 21 country-level P. vivax values for
  2024, ready to paste into the separate `PAHO Raw Import` Google Sheet tab.

The script validates the Tab 27 title and year, expected country coverage,
unique country rows, non-negative values, exact two-column output schema, and
agreement between the country-level sum and PAHO's `All` P. vivax aggregate.
PAHO source blanks remain blank rather than being silently converted to zero.

Microsoft Edge or Google Chrome must be installed. If neither is in its usual
Windows location, set the `PAHO_BROWSER` environment variable to the browser
executable before running the script.

After review, paste the CSV into `PAHO Raw Import`; the sheet-side mapping can
use these values for the relevant South American countries' `2024 Case
Numbers`. Like the APLMA tool, this script contains no Google credentials and
never edits a Google Sheet, repository production dataset, or deployed website.

## Combined 2024 case-number lookup

`Char Data for Prototype` obtains `2024 Case Numbers` from both reviewed raw
imports. With `Country` in column B and `2024 Case Numbers` in column H, paste
the following formula into `H2` and fill it down the country rows:

```excel
=IF($B2="","",IFNA(VLOOKUP($B2,'APLMA Raw Import'!$A:$C,3,FALSE),IFNA(VLOOKUP(SUBSTITUTE($B2," ","-"),'APLMA Raw Import'!$A:$C,3,FALSE),IFNA(VLOOKUP($B2,'PAHO Raw Import'!$A:$B,2,FALSE),""))))
```

The lookup uses the reviewed APLMA value first, including a deterministic
`Timor Leste`/`Timor-Leste` fallback, and then checks PAHO. Countries absent
from both raw-import tabs remain blank. The two source regions do not currently
overlap. Keep column H formatted as a number, and do not replace its formulas
with pasted case values.
