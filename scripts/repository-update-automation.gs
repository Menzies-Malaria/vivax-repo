/**
 * @OnlyCurrentDoc
 *
 * Malaria Policy Repository submission-review automation.
 *
 * Install this as a spreadsheet-bound Google Apps Script in the workbook that
 * contains Submissions, Change Log, Version History, and the prototype data
 * tabs. Run validateRepositoryAutomation(), then installRepositoryAutomation().
 *
 * The workflow deliberately uses header names and stable Record IDs rather
 * than fixed column numbers. A submission becomes one Change Log row per
 * proposed field change. Only an explicitly approved, public Change Log row is
 * allowed to update a public prototype data tab.
 */

const REPOSITORY_AUTOMATION = Object.freeze({
  submissionsSheet: "Submissions",
  changeLogSheet: "Change Log",
  versionHistorySheet: "Version History",
  characteristicSheetNames: [
    "Char Data for Prototype",
    "Characteristic Data for Prototype"
  ],
  caseSheetNames: [
    "Case Data for Prototype",
    "Case Mgmt Data Points for Prototype"
  ],
  timezone: "Australia/Sydney"
});

// These public-data fields are populated from a separate reviewed import and
// must not be overwritten by an approved partner submission.
const EXTERNALLY_MANAGED_FIELDS = Object.freeze({
  "Characteristic Data": ["2024 Case Numbers"]
});

const CHANGE_LOG_SOURCE_TYPES = Object.freeze([
  "Form submission",
  "Email",
  "National guideline",
  "National Strategic Plan",
  "Programme confirmation",
  "Published research",
  "Other"
]);

// Exact mappings only. Add a new entry deliberately when Form wording changes;
// do not guess categories using fuzzy or partial-text matching.
const SOURCE_TYPE_EXACT_MAP = Object.freeze({
  "Email/correspondence": "Email"
});

const CHANGE_LOG_HEADERS = Object.freeze([
  "Submission ID",
  "Change ID",
  "Submission Timestamp",
  "Country",
  "Dataset",
  "Record ID",
  "Target Record",
  "Field Name",
  "Change Action",
  "Current Value",
  "Proposed Value",
  "Effective Date",
  "Public Summary",
  "Source Type",
  "Public Source Link",
  "Visibility",
  "Review Status",
  "Reviewed By",
  "Reviewed At",
  "Internal Notes",
  "Apply Status",
  "Applied At",
  "Error Message",
  "Published Date",
  "Publish on Production Website",
  "Publish on Prototype Website"
]);

const VERSION_HISTORY_HEADERS = Object.freeze([
  "History ID",
  "Change ID",
  "Submission ID",
  "Submission Timestamp",
  "Country",
  "Dataset",
  "Record ID",
  "Target Record",
  "Field Name",
  "Change Action",
  "Previous Value",
  "New Value",
  "Effective Date",
  "Applied At",
  "Source Type",
  "Public Source Link",
  "Reviewed By",
  "Public Summary",
  "Visibility",
  "Published Date",
  "Publish on Production Website",
  "Publish on Prototype Website"
]);

const QUESTIONS = Object.freeze({
  timestamp: "Timestamp",
  country: "Country",
  otherCountry: "If you chose \"Other (not listed)\", what is the country name?",
  summary: "What has changed, or what would you like to correct? (General information)",
  sourceType: "Source of this information",
  sourceOther: "If you selected \"Other\", please describe the source",
  sourceLink: "Source link, document link, or reference",
  effectiveDate: "Effective date of the reported change, if known",
  internalNotes: "Any other notes for the repository team  ",
  diagnosticVisibility: "Diagnostics and schizontocidal treatment information visibility",
  g6pdVisibility: "May the G6PD-testing information provided in this section be shown on the public website? ",
  radicalVisibility: "May the radical-cure treatment information provided in this section be shown on the public website? ",
  implementationVisibility: "May the implementation, follow-up, and pregnancy information provided in this section be shown on the public website? ",
  documentVisibility: "May the case-number and policy-document information provided in this section be shown on the public website? ",
  programmeVisibility: "May the programme and country-context information provided in this section be shown on the public website?  ",
  contactConsent: "Has this person consented to having their contact details displayed publicly in the repository?"
});

/** Install the form-submit and Change Log review triggers once. */
function installRepositoryAutomation() {
  validateRepositoryAutomation();

  const spreadsheet = SpreadsheetApp.getActive();
  const managedHandlers = ["handleRepositoryFormSubmit", "handleChangeLogReview"];
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (managedHandlers.indexOf(trigger.getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  ScriptApp.newTrigger("handleRepositoryFormSubmit")
    .forSpreadsheet(spreadsheet)
    .onFormSubmit()
    .create();

  ScriptApp.newTrigger("handleChangeLogReview")
    .forSpreadsheet(spreadsheet)
    .onEdit()
    .create();

  spreadsheet.toast(
    "New submissions will be expanded into Change Log rows. A row is applied only when Review Status is changed to Approved.",
    "Repository automation installed",
    8
  );
}

/** Validate sheets, unique headers, Record IDs, and mapped production fields. */
function validateRepositoryAutomation() {
  const spreadsheet = SpreadsheetApp.getActive();
  const submissions = requireSheet_(spreadsheet, REPOSITORY_AUTOMATION.submissionsSheet);
  const changeLog = requireSheet_(spreadsheet, REPOSITORY_AUTOMATION.changeLogSheet);
  const history = requireSheet_(spreadsheet, REPOSITORY_AUTOMATION.versionHistorySheet);
  const characteristic = datasetSheet_(spreadsheet, "Characteristic Data");
  const caseManagement = datasetSheet_(spreadsheet, "Case Management Data");

  assertUniqueHeaders_(submissions);
  assertExactHeaders_(changeLog, CHANGE_LOG_HEADERS);
  assertExactHeaders_(history, VERSION_HISTORY_HEADERS);
  assertUniqueRecordIds_(characteristic);
  assertUniqueRecordIds_(caseManagement);

  const missing = [];
  directMappings_().forEach(function(mapping) {
    const sheet = mapping.dataset === "Characteristic Data" ? characteristic : caseManagement;
    const headers = headerMap_(sheet);
    if (!Object.prototype.hasOwnProperty.call(headers, mapping.field)) {
      missing.push(sheet.getName() + ": " + mapping.field);
    }
  });

  regimenFields_().forEach(function(fieldName) {
    if (!Object.prototype.hasOwnProperty.call(headerMap_(caseManagement), fieldName)) {
      missing.push(caseManagement.getName() + ": " + fieldName);
    }
  });

  if (missing.length) {
    throw new Error(
      "Mapped production columns are missing:\n- " + unique_(missing).join("\n- ")
    );
  }

  const message = "Validation passed. Submissions has unique headers, Change Log and Version History match the required schemas, and both prototype datasets have unique Record IDs.";
  console.log(message);
  return message;
}

/** Installable form-submit trigger. */
function handleRepositoryFormSubmit(event) {
  if (!event || !event.range) {
    throw new Error("This function must be called by a spreadsheet form-submit trigger.");
  }
  if (event.range.getSheet().getName() !== REPOSITORY_AUTOMATION.submissionsSheet) {
    return;
  }
  processSubmissionRow_(event.range.getRow());
}

/** Process the newest response manually during initial testing. */
function processLatestSubmission() {
  const sheet = requireSheet_(SpreadsheetApp.getActive(), REPOSITORY_AUTOMATION.submissionsSheet);
  if (sheet.getLastRow() < 2) {
    throw new Error("Submissions does not contain a response row.");
  }
  processSubmissionRow_(sheet.getLastRow());
}

/** Reprocess a specific response row when testing or recovering a trigger. */
function processSubmissionRow(rowNumber) {
  processSubmissionRow_(Number(rowNumber));
}

function processSubmissionRow_(rowNumber) {
  const lock = LockService.getDocumentLock();
  lock.waitLock(30000);
  try {
    const spreadsheet = SpreadsheetApp.getActive();
    const submissions = requireSheet_(spreadsheet, REPOSITORY_AUTOMATION.submissionsSheet);
    const changeLog = requireSheet_(spreadsheet, REPOSITORY_AUTOMATION.changeLogSheet);

    if (!Number.isInteger(rowNumber) || rowNumber < 2 || rowNumber > submissions.getLastRow()) {
      throw new Error("Invalid Submissions row: " + rowNumber);
    }

    const response = rowObject_(submissions, rowNumber);
    const country = submissionCountry_(response);
    if (!country) {
      throw new Error("Submission row " + rowNumber + " does not contain a country.");
    }

    const submissionId = submissionId_(response[QUESTIONS.timestamp], rowNumber);
    if (changeLogContainsSubmission_(changeLog, submissionId)) {
      throw new Error("Submission has already been imported: " + submissionId);
    }

    const changes = proposedChanges_(response);
    if (!changes.length) {
      throw new Error("Submission contains no non-empty fields mapped to a prototype dataset.");
    }

    const common = submissionContext_(response, country, submissionId);
    const rows = changes.map(function(change, index) {
      const target = resolveTarget_(spreadsheet, country, change);
      const currentValue = target.recordId && target.fieldColumn
        ? target.sheet.getRange(target.row, target.fieldColumn).getValue()
        : "";

      const row = blankObject_(CHANGE_LOG_HEADERS);
      row["Submission ID"] = submissionId;
      row["Change ID"] = submissionId + "-C" + String(index + 1).padStart(3, "0");
      row["Submission Timestamp"] = common.submissionTimestamp;
      row["Country"] = country;
      row["Dataset"] = change.dataset;
      row["Record ID"] = target.recordId;
      row["Target Record"] = target.targetRecord;
      row["Field Name"] = change.field;
      row["Change Action"] = "Update";
      row["Current Value"] = currentValue;
      row["Proposed Value"] = change.value;
      row["Effective Date"] = common.effectiveDate;
      row["Public Summary"] = common.publicSummary || ("Update to " + change.field + ".");
      row["Source Type"] = common.sourceType;
      row["Public Source Link"] = change.sourceLink || common.sourceLink;
      row["Visibility"] = change.visibility;
      row["Review Status"] = "Pending";
      row["Internal Notes"] = common.internalNotes;
      row["Apply Status"] = "Not Applied";
      row["Error Message"] = target.error;
      row["Publish on Production Website"] = false;
      row["Publish on Prototype Website"] = false;
      return CHANGE_LOG_HEADERS.map(function(header) { return row[header]; });
    });

    const firstChangeLogRow = firstAvailableDataBlock_(
      changeLog,
      "Submission ID",
      rows.length
    );
    changeLog.getRange(firstChangeLogRow, 1, rows.length, CHANGE_LOG_HEADERS.length)
      .setValues(rows);
  } finally {
    lock.releaseLock();
  }
}

/** Installable edit trigger. Approval must be the reviewer's last edit. */
function handleChangeLogReview(event) {
  if (!event || !event.range || event.range.getNumRows() !== 1 || event.range.getNumColumns() !== 1) {
    return;
  }

  const sheet = event.range.getSheet();
  if (sheet.getName() !== REPOSITORY_AUTOMATION.changeLogSheet || event.range.getRow() < 2) {
    return;
  }

  const headers = headerMap_(sheet);
  if (event.range.getColumn() !== headers["Review Status"] || String(event.value) !== "Approved") {
    return;
  }

  applyChangeLogRow_(event.range.getRow());
}

/** Apply all approved rows that have not yet been applied. */
function applyAllApprovedChanges() {
  const sheet = requireSheet_(SpreadsheetApp.getActive(), REPOSITORY_AUTOMATION.changeLogSheet);
  for (let row = 2; row <= sheet.getLastRow(); row += 1) {
    const item = rowObject_(sheet, row);
    if (String(item["Review Status"]) === "Approved" && String(item["Apply Status"]) !== "Applied") {
      applyChangeLogRow_(row);
    }
  }
}

function applyChangeLogRow_(rowNumber) {
  const lock = LockService.getDocumentLock();
  lock.waitLock(30000);
  try {
    const spreadsheet = SpreadsheetApp.getActive();
    const changeLog = requireSheet_(spreadsheet, REPOSITORY_AUTOMATION.changeLogSheet);
    const history = requireSheet_(spreadsheet, REPOSITORY_AUTOMATION.versionHistorySheet);
    const item = rowObject_(changeLog, rowNumber);

    if (String(item["Apply Status"]) === "Applied") {
      return;
    }
    if (String(item["Review Status"]) !== "Approved") {
      return;
    }
    if (String(item["Visibility"]) !== "Public") {
      setChangeLogResult_(changeLog, rowNumber, "Not Applied", "", "Non-public values are not written to public prototype data tabs.");
      return;
    }

    try {
      const dataSheet = datasetSheet_(spreadsheet, String(item["Dataset"]));
      const managedFields = EXTERNALLY_MANAGED_FIELDS[String(item["Dataset"])] || [];
      if (managedFields.indexOf(String(item["Field Name"])) !== -1) {
        throw new Error(
          item["Field Name"] +
          " is managed from APLMA Raw Import and cannot be overwritten through Change Log automation."
        );
      }
      const headers = headerMap_(dataSheet);
      const recordColumn = headers["Record ID"];
      const fieldColumn = headers[String(item["Field Name"])];
      if (!recordColumn) {
        throw new Error(dataSheet.getName() + " does not have a Record ID column.");
      }
      if (!fieldColumn) {
        throw new Error("Field does not exist in " + dataSheet.getName() + ": " + item["Field Name"]);
      }

      const recordRow = findUniqueRow_(dataSheet, recordColumn, String(item["Record ID"]));
      if (!recordRow) {
        throw new Error("Record ID is missing or not unique: " + item["Record ID"]);
      }

      const targetCell = dataSheet.getRange(recordRow, fieldColumn);
      const previousValue = targetCell.getValue();
      const action = String(item["Change Action"]);
      const newValue = action === "Clear existing value" ? "" : item["Proposed Value"];
      if (action !== "Update" && action !== "Clear existing value") {
        throw new Error("Unsupported Change Action: " + action);
      }
      if (action === "Update" && isBlank_(newValue)) {
        throw new Error("A blank proposed value cannot be applied as Update. Select Clear existing value explicitly.");
      }

      const now = new Date();
      const publishedDate = item["Published Date"] || now;
      const historyItem = blankObject_(VERSION_HISTORY_HEADERS);
      historyItem["History ID"] = "HIST-" + Utilities.getUuid();
      historyItem["Change ID"] = item["Change ID"];
      historyItem["Submission ID"] = item["Submission ID"];
      historyItem["Submission Timestamp"] = item["Submission Timestamp"];
      historyItem["Country"] = item["Country"];
      historyItem["Dataset"] = item["Dataset"];
      historyItem["Record ID"] = item["Record ID"];
      historyItem["Target Record"] = item["Target Record"];
      historyItem["Field Name"] = item["Field Name"];
      historyItem["Change Action"] = item["Change Action"];
      historyItem["Previous Value"] = previousValue;
      historyItem["New Value"] = newValue;
      historyItem["Effective Date"] = item["Effective Date"];
      historyItem["Applied At"] = now;
      historyItem["Source Type"] = item["Source Type"];
      historyItem["Public Source Link"] = item["Public Source Link"];
      historyItem["Reviewed By"] = item["Reviewed By"];
      historyItem["Public Summary"] = item["Public Summary"];
      historyItem["Visibility"] = item["Visibility"];
      historyItem["Published Date"] = publishedDate;
      historyItem["Publish on Production Website"] = booleanValue_(item["Publish on Production Website"]);
      historyItem["Publish on Prototype Website"] = booleanValue_(item["Publish on Prototype Website"]);

      targetCell.setValue(newValue);
      try {
        const historyRow = firstAvailableDataBlock_(history, "History ID", 1);
        history.getRange(historyRow, 1, 1, VERSION_HISTORY_HEADERS.length)
          .setValues([VERSION_HISTORY_HEADERS.map(function(header) { return historyItem[header]; })]);
      } catch (historyError) {
        targetCell.setValue(previousValue);
        throw historyError;
      }

      const changeHeaders = headerMap_(changeLog);
      changeLog.getRange(rowNumber, changeHeaders["Current Value"]).setValue(previousValue);
      changeLog.getRange(rowNumber, changeHeaders["Reviewed At"]).setValue(now);
      changeLog.getRange(rowNumber, changeHeaders["Applied At"]).setValue(now);
      changeLog.getRange(rowNumber, changeHeaders["Published Date"]).setValue(publishedDate);
      setChangeLogResult_(changeLog, rowNumber, "Applied", now, "");
    } catch (error) {
      setChangeLogResult_(changeLog, rowNumber, "Failed", "", error.message);
      throw error;
    }
  } finally {
    lock.releaseLock();
  }
}

function directMappings_() {
  const q = QUESTIONS;
  return [
    map_("Type of malaria diagnostic used ", "Characteristic Data", "Type of malaria diagnostic (e.g., RDT, lab result, serology)", "characteristic", q.diagnosticVisibility),
    map_("P. vivax serological testing or Pv Serotat information ", "Characteristic Data", "Pv Serotat", "characteristic", q.diagnosticVisibility),
    map_("First-line schizontocidal treatment for uncomplicated P. vivax malaria ", "Characteristic Data", "Schizontocidal - Pv 1st line treatment", "characteristic", q.diagnosticVisibility),
    map_("First-line schizontocidal treatment for uncomplicated P. vivax malaria ", "Case Management Data", "Schizontocidal Drug", "case-base", q.diagnosticVisibility),
    map_("Rationale for ACT use  ", "Characteristic Data", "Rationale for ACT use", "characteristic", q.diagnosticVisibility),
    map_("Second-line schizontocidal treatment  ", "Characteristic Data", "Schizontocidal Pv 2nd line treatment", "characteristic", q.diagnosticVisibility),
    map_("Research or projects determining G6PD deficiency prevalence  ", "Characteristic Data", "Projects/Research determining G6PDd prevalence", "characteristic", q.g6pdVisibility),
    map_("Is G6PD testing included in current national guidelines?", "Characteristic Data", "Guidelines G6PD testing (Y/N)", "characteristic", q.g6pdVisibility),
    map_("Is G6PD testing included in current national guidelines?", "Case Management Data", "Policy on G6PD Testing", "case-base", q.g6pdVisibility),
    map_("Policy on G6PD testing — details  ", "Case Management Data", "Policy on G6PD Testing - details", "case-base", q.g6pdVisibility),
    map_("Is G6PD testing implemented in practice?", "Characteristic Data", "Implementation: G6PD testing (Y/N,partial)", "characteristic", q.g6pdVisibility),
    map_("Is G6PD testing implemented in practice?", "Case Management Data", "Implementation of G6PD Testing", "case-base", q.g6pdVisibility),
    map_("Implementation of G6PD testing — details  ", "Case Management Data", "Implementation of G6PD Testing - details", "case-base", q.g6pdVisibility),
    map_("Type of G6PD testing used (if any)", "Characteristic Data", "Type of G6PD testing", "characteristic", q.g6pdVisibility),
    map_("Year G6PD testing implementation began  ", "Case Management Data", "Year of G6PD Implementation", "case-base", q.g6pdVisibility),
    map_("Health-system level of G6PD implementation — details  ", "Case Management Data", "Health System Level of G6PD Implementation - details", "case-base", q.g6pdVisibility),
    map_("G6PD-status categories used in the national policy  ", "Case Management Data", "Categorization of G6PD Status Used", "case-base", q.g6pdVisibility),
    map_("Please provide the enzyme-activity thresholds or definitions used for these categories, if specified.  ", "Case Management Data", "Definition of 100% Activity", "case-base", q.g6pdVisibility),
    map_("Overall policy on primaquine (PQ) for P. vivax radical cure", "Case Management Data", "Policy on PQ", "case-base", q.radicalVisibility),
    map_("Additional safety recommendations (e.g. supervision, counselling,   monitoring, or transfusion arrangements)", "Case Management Data", "Additional Safey Recommendations", "case-base", q.radicalVisibility),
    map_("Adult primaquine dosage or total-dose chart  ", "Case Management Data", "Dosage chart PQ vs total dose (adult)", "case-base", q.radicalVisibility),
    map_("Primaquine weight-based banding  ", "Case Management Data", "PQ Weight-based banding", "case-base", q.radicalVisibility),
    map_("Schizontocidal treatment weight-based banding  ", "Case Management Data", "Schizontocidal weight-based banding", "case-base", q.radicalVisibility),
    map_("Is radical cure treatment implemented as per national policy?", "Case Management Data", "Implementation of Treatment", "case-base", q.implementationVisibility),
    map_("Please describe how and where radical-cure treatment is implemented  ", "Case Management Data", "Implementation of Treatment - details", "case-base", q.implementationVisibility),
    map_("Year treatment implementation began (if known)", "Case Management Data", "Year of Treatment Policy Implementation", "case-base", q.implementationVisibility),
    map_("Type of treatment follow-up (by whom, how often, where)", "Case Management Data", "Type of treatment follow-up (by whom, how often, where)", "case-base", q.implementationVisibility),
    map_("Is treatment follow-up implemented?", "Case Management Data", "Implementatin of follow-up", "case-base", q.implementationVisibility),
    map_("Please provide any additional details about follow-up implementation  ", "Case Management Data", "Comments [for repository country profile]", "case-base", q.implementationVisibility),
    map_("Primaquine recommendations during pregnancy  ", "Case Management Data", "Pregnant PQ recommedation", "case-base", q.implementationVisibility),
    map_("Recommendations for treatment during the first trimester of pregnancy  ", "Case Management Data", "Pregnant - treatment 1st trimester", "case-base", q.implementationVisibility),
    map_("Recommendations for treatment during the second and third trimesters  ", "Case Management Data", "Pregnant - treatment 2-3rd trimester", "case-base", q.implementationVisibility),
    map_("Is chloroquine prophylaxis recommended during pregnancy?  ", "Case Management Data", "Pregnant - CQ Prophylaxis (Y/N)", "case-base", q.implementationVisibility),
    map_("Year of last formal policy / guideline update", "Case Management Data", "Last Policy Update", "case-base", q.documentVisibility),
    map_("Link to national malaria treatment guidelines (URL)", "Case Management Data", "Treatment Guidelines", "case-base", q.documentVisibility, true),
    map_("Link to National Strategic Plan (URL)", "Case Management Data", "National Strategic Plan", "case-base", q.documentVisibility, true),
    map_("Treatments or policy changes under active consideration", "Case Management Data", "Treatments Under Consideration", "case-base", q.documentVisibility),
    map_("2023 reported P. vivax case numbers", "Characteristic Data", "2023 Case Numbers", "characteristic", q.documentVisibility),
    map_("2024 reported P. vivax case numbers", "Characteristic Data", "2024 Case Numbers", "characteristic", q.documentVisibility),
    map_("2025 reported P. vivax case numbers", "Characteristic Data", "2025 Case Numbers", "characteristic", q.documentVisibility),
    map_("National malaria programme phase", "Characteristic Data", "Program Phase", "characteristic", q.programmeVisibility),
    map_("Community malaria care — details  ", "Characteristic Data", "Community malaria care - details", "characteristic", q.programmeVisibility),
    map_("Community P. vivax care — details  ", "Characteristic Data", "Community vivax care - details", "characteristic", q.programmeVisibility),
    map_("Subnational programme phases — details  ", "Characteristic Data", "Details of subnational program phases", "characteristic", q.programmeVisibility),
    map_("Cross-border transmission — details  ", "Characteristic Data", "Cross-border transmission - details", "characteristic", q.programmeVisibility),
    map_("Mobile and migrant populations — details  ", "Characteristic Data", "Mobile Migrant Populations - details", "characteristic", q.programmeVisibility),
    map_("High-risk populations  ", "Characteristic Data", "Type of high risk populations", "characteristic", q.programmeVisibility),
    map_("Programme contact name, organisation, and email (if updating contact information)", "Characteristic Data", "Contact", "characteristic", q.programmeVisibility, false, true),
    map_("Other case-management comments for the country profile ", "Case Management Data", "Other Comments", "case-base", q.programmeVisibility)
  ];
}

function map_(question, dataset, field, target, visibilityQuestion, sourceLink, contact) {
  return {
    question: question,
    dataset: dataset,
    field: field,
    target: target,
    visibilityQuestion: visibilityQuestion,
    sourceLink: Boolean(sourceLink),
    contact: Boolean(contact)
  };
}

function proposedChanges_(response) {
  const changes = [];
  directMappings_().forEach(function(mapping) {
    const value = responseValue_(response, mapping.question);
    if (isBlank_(value)) {
      return;
    }
    let visibility = visibilityValue_(responseValue_(response, mapping.visibilityQuestion));
    if (mapping.contact && !/^yes\b/i.test(String(responseValue_(response, QUESTIONS.contactConsent)))) {
      visibility = "Internal";
    }
    changes.push({
      dataset: mapping.dataset,
      field: mapping.field,
      target: mapping.target,
      value: value,
      visibility: visibility,
      sourceLink: mapping.sourceLink ? value : ""
    });
  });

  addNextPolicyChange_(changes, response);
  addRegimenChanges_(changes, response);
  return changes;
}

function addNextPolicyChange_(changes, response) {
  const planned = responseValue_(response, "Is another policy update planned?");
  const year = responseValue_(response, "Expected year of the next policy update, if known  ");
  if (isBlank_(planned) && isBlank_(year)) {
    return;
  }
  const value = [planned, year].filter(function(item) { return !isBlank_(item); }).join(", ");
  changes.push({
    dataset: "Case Management Data",
    field: "Next policy update (Y/N, Year)",
    target: "case-base",
    value: value,
    visibility: visibilityValue_(responseValue_(response, QUESTIONS.documentVisibility)),
    sourceLink: ""
  });
}

function addRegimenChanges_(changes, response) {
  const definitions = [
    {
      target: "case-normal",
      question: "Which radical-cure regimen is recommended when G6PD status is normal? Select all that apply",
      detail: "Dose, duration, implementation conditions, or other regimen details for patients with normal G6PD status  "
    },
    {
      target: "case-mild",
      question: "Which radical-cure regimen is recommended for mild or moderate G6PD deficiency? Select all that apply",
      detail: "Dose, duration, implementation conditions, or other regimen details for mild or moderate G6PD deficiency  "
    },
    {
      target: "case-severe",
      question: "Which radical-cure regimen is recommended for severe G6PD deficiency? Select all that apply ",
      detail: "Dose, duration, implementation conditions, or other regimen details for severe G6PD deficiency  "
    },
    {
      target: "case-unknown",
      question: "Which radical-cure regimen is recommended when G6PD status is unknown or testing is unavailable? Select all that apply ",
      detail: "Dose, duration, implementation conditions, or other regimen details when G6PD status is unknown or testing is unavailable  "
    }
  ];

  const optionToField = {
    "14-day low-dose primaquine": "Low-dose PQ14 (0.25mg/kg)",
    "14-day high-dose primaquine": "High-dose PQ14 (0.5mg/kg)",
    "7-day low-dose primaquine": "Low-dose PQ7 (0.5mg/kg)",
    "7-day high-dose primaquine": "High-dose PQ7 (1mg/kg)",
    "tafenoquine": "Tafenoquine",
    "8-week primaquine": "8-week PQ"
  };

  definitions.forEach(function(definition) {
    const regimen = responseValue_(response, definition.question);
    const detail = responseValue_(response, definition.detail);
    const visibility = visibilityValue_(responseValue_(response, QUESTIONS.radicalVisibility));

    if (!isBlank_(regimen)) {
      const selected = String(regimen).split(",").map(function(value) {
        return value.trim().toLowerCase();
      });
      Object.keys(optionToField).forEach(function(option) {
        changes.push({
          dataset: "Case Management Data",
          field: optionToField[option],
          target: definition.target,
          value: selected.indexOf(option) !== -1 ? "Yes" : "No",
          visibility: visibility,
          sourceLink: ""
        });
      });
    }

    if (!isBlank_(detail)) {
      changes.push({
        dataset: "Case Management Data",
        field: "Policy on PQ",
        target: definition.target,
        value: detail,
        visibility: visibility,
        sourceLink: ""
      });
    }
  });
}

function regimenFields_() {
  return [
    "Low-dose PQ14 (0.25mg/kg)",
    "High-dose PQ14 (0.5mg/kg)",
    "Low-dose PQ7 (0.5mg/kg)",
    "High-dose PQ7 (1mg/kg)",
    "Tafenoquine",
    "8-week PQ",
    "Policy on PQ"
  ];
}

function resolveTarget_(spreadsheet, country, change) {
  const sheet = datasetSheet_(spreadsheet, change.dataset);
  const headers = headerMap_(sheet);
  const recordColumn = headers["Record ID"];
  const countryColumn = headers["Country"];
  const fieldColumn = headers[change.field];
  if (!recordColumn || !countryColumn) {
    return unresolvedTarget_(sheet, change, "Dataset is missing Record ID or Country.");
  }
  if (!fieldColumn) {
    return unresolvedTarget_(sheet, change, "Mapped field is missing: " + change.field);
  }

  const lastRow = sheet.getLastRow();
  const width = Math.max(recordColumn, countryColumn, headers["Categorization of G6PD Status Used"] || 0);
  const values = lastRow >= 2 ? sheet.getRange(2, 1, lastRow - 1, width).getValues() : [];
  const candidates = [];
  values.forEach(function(row, index) {
    const rowCountry = String(row[countryColumn - 1] || "");
    const categoryColumn = headers["Categorization of G6PD Status Used"];
    const category = categoryColumn ? String(row[categoryColumn - 1] || "") : "";
    if (targetMatches_(country, rowCountry, category, change.target)) {
      candidates.push({
        row: index + 2,
        recordId: String(row[recordColumn - 1] || ""),
        targetRecord: rowCountry
      });
    }
  });

  if (candidates.length !== 1 || !candidates[0].recordId) {
    const reason = candidates.length === 0
      ? "No matching target record; reviewer must add or select a Record ID."
      : "Multiple matching target records; reviewer must select one Record ID: " + candidates.map(function(item) { return item.recordId; }).join(", ");
    return unresolvedTarget_(sheet, change, reason, country + " — " + targetLabel_(change.target));
  }

  return {
    sheet: sheet,
    row: candidates[0].row,
    recordId: candidates[0].recordId,
    targetRecord: candidates[0].targetRecord,
    fieldColumn: fieldColumn,
    error: ""
  };
}

function targetMatches_(submittedCountry, rowCountry, category, target) {
  const submitted = canonicalCountry_(submittedCountry);
  const base = canonicalCountry_(caseBaseCountry_(rowCountry));
  if (submitted !== base) {
    return false;
  }
  if (target === "characteristic" || target === "case-base") {
    return canonicalCountry_(rowCountry) === submitted;
  }

  const searchable = (rowCountry + " " + category).toLowerCase();
  if (target === "case-normal") {
    return /g6pd\s+normal|normal\s+(male|female)/i.test(searchable) && !/relapse/i.test(searchable);
  }
  if (target === "case-mild") {
    return /(intermediate|mild|moderate)/i.test(searchable) && !/severe/i.test(searchable);
  }
  if (target === "case-severe") {
    return /severe|severely/i.test(searchable);
  }
  if (target === "case-unknown") {
    return /if no testing available|testing unavailable|g6pd unknown|unknown status/i.test(searchable);
  }
  return false;
}

function unresolvedTarget_(sheet, change, error, label) {
  return {
    sheet: sheet,
    row: 0,
    recordId: "",
    targetRecord: label || targetLabel_(change.target),
    fieldColumn: 0,
    error: error
  };
}

function targetLabel_(target) {
  const labels = {
    "characteristic": "Characteristic record",
    "case-base": "General case-management record",
    "case-normal": "G6PD normal record",
    "case-mild": "Mild/moderate G6PD-deficiency record",
    "case-severe": "Severe G6PD-deficiency record",
    "case-unknown": "G6PD unknown/no-testing record"
  };
  return labels[target] || target;
}

function submissionContext_(response, country, submissionId) {
  const rawSourceType = String(responseValue_(response, QUESTIONS.sourceType) || "").trim();
  const sourceType = sourceTypeValue_(rawSourceType);
  const sourceOther = String(responseValue_(response, QUESTIONS.sourceOther) || "").trim();
  let internalNotes = String(responseValue_(response, QUESTIONS.internalNotes) || "").trim();
  if (rawSourceType === "Other" && sourceOther) {
    internalNotes = [internalNotes, "Other source: " + sourceOther]
      .filter(function(value) { return !isBlank_(value); })
      .join("\n");
  }
  return {
    country: country,
    submissionId: submissionId,
    submissionTimestamp: responseValue_(response, QUESTIONS.timestamp),
    effectiveDate: responseValue_(response, QUESTIONS.effectiveDate),
    publicSummary: responseValue_(response, QUESTIONS.summary),
    sourceType: sourceType,
    sourceLink: responseValue_(response, QUESTIONS.sourceLink),
    internalNotes: internalNotes
  };
}

function sourceTypeValue_(rawSourceType) {
  const canonical = Object.prototype.hasOwnProperty.call(SOURCE_TYPE_EXACT_MAP, rawSourceType)
    ? SOURCE_TYPE_EXACT_MAP[rawSourceType]
    : rawSourceType;
  if (CHANGE_LOG_SOURCE_TYPES.indexOf(canonical) === -1) {
    throw new Error(
      "Unmapped Source Type from Submissions: \"" + rawSourceType +
      "\". Add an explicit entry to SOURCE_TYPE_EXACT_MAP."
    );
  }
  return canonical;
}

function submissionCountry_(response) {
  const selected = String(responseValue_(response, QUESTIONS.country) || "").trim();
  if (/^other\b/i.test(selected)) {
    return String(responseValue_(response, QUESTIONS.otherCountry) || "").trim();
  }
  return selected;
}

function submissionId_(timestamp, rowNumber) {
  const date = timestamp instanceof Date && !isNaN(timestamp.valueOf()) ? timestamp : new Date(timestamp);
  const stamp = isNaN(date.valueOf())
    ? "UNKNOWN"
    : Utilities.formatDate(date, REPOSITORY_AUTOMATION.timezone, "yyyyMMdd-HHmmss");
  return "SUB-" + stamp + "-R" + rowNumber;
}

function visibilityValue_(answer) {
  const value = String(answer || "").toLowerCase();
  if (value.indexOf("public") !== -1 || /^yes\b/.test(value)) {
    return "Public";
  }
  if (value.indexOf("partner") !== -1) {
    return "Partner-only";
  }
  return "Internal";
}

function datasetSheet_(spreadsheet, dataset) {
  const candidates = dataset === "Characteristic Data"
    ? REPOSITORY_AUTOMATION.characteristicSheetNames
    : dataset === "Case Management Data"
      ? REPOSITORY_AUTOMATION.caseSheetNames
      : [];
  for (let index = 0; index < candidates.length; index += 1) {
    const sheet = spreadsheet.getSheetByName(candidates[index]);
    if (sheet) {
      return sheet;
    }
  }
  throw new Error("No configured prototype sheet found for dataset: " + dataset + ". Tried: " + candidates.join(", "));
}

function requireSheet_(spreadsheet, name) {
  const sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    throw new Error("Required sheet not found: " + name);
  }
  return sheet;
}

function rowObject_(sheet, rowNumber) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const values = sheet.getRange(rowNumber, 1, 1, headers.length).getValues()[0];
  const result = {};
  headers.forEach(function(header, index) {
    result[String(header)] = values[index];
  });
  return result;
}

function headerMap_(sheet) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const result = {};
  headers.forEach(function(header, index) {
    if (!isBlank_(header)) {
      result[String(header)] = index + 1;
    }
  });
  return result;
}

/**
 * Return the first consecutive block of unused data rows based on a stable key
 * column. This deliberately ignores formatting, dropdowns, formulas, and
 * unchecked checkboxes in other columns, which can make getLastRow() report a
 * preformatted row far below the actual data.
 */
function firstAvailableDataBlock_(sheet, keyHeader, requiredRows) {
  const count = Number(requiredRows);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("Required row count must be a positive integer.");
  }

  const keyColumn = headerMap_(sheet)[keyHeader];
  if (!keyColumn) {
    throw new Error(sheet.getName() + " is missing key header: " + keyHeader);
  }

  const availableRows = Math.max(sheet.getMaxRows() - 1, 0);
  const values = availableRows
    ? sheet.getRange(2, keyColumn, availableRows, 1).getDisplayValues().flat()
    : [];

  let blockStart = -1;
  let blockLength = 0;
  for (let index = 0; index < values.length; index += 1) {
    if (isBlank_(values[index])) {
      if (blockLength === 0) {
        blockStart = index;
      }
      blockLength += 1;
      if (blockLength >= count) {
        return blockStart + 2;
      }
    } else {
      blockStart = -1;
      blockLength = 0;
    }
  }

  const rowsToAdd = Math.max(count - blockLength, 1);
  sheet.insertRowsAfter(sheet.getMaxRows(), rowsToAdd);
  return blockLength > 0
    ? values.length - blockLength + 2
    : sheet.getMaxRows() - rowsToAdd + 1;
}

function assertUniqueHeaders_(sheet) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const blanks = headers.filter(isBlank_);
  const duplicates = headers.filter(function(header, index) {
    return headers.indexOf(header) !== index;
  });
  if (blanks.length || duplicates.length) {
    throw new Error(sheet.getName() + " has blank or duplicate headers: " + unique_(duplicates).join(", "));
  }
}

function assertExactHeaders_(sheet, expected) {
  assertUniqueHeaders_(sheet);
  const actual = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  if (actual.length !== expected.length || actual.some(function(header, index) { return header !== expected[index]; })) {
    throw new Error(sheet.getName() + " headers do not exactly match the documented schema and order.");
  }
}

function assertUniqueRecordIds_(sheet) {
  const column = headerMap_(sheet)["Record ID"];
  if (!column) {
    throw new Error(sheet.getName() + " is missing Record ID.");
  }
  const values = sheet.getLastRow() < 2
    ? []
    : sheet.getRange(2, column, sheet.getLastRow() - 1, 1).getValues().flat().map(String);
  const blank = values.some(isBlank_);
  const duplicate = values.filter(function(value, index) { return values.indexOf(value) !== index; });
  if (blank || duplicate.length) {
    throw new Error(sheet.getName() + " has blank or duplicate Record IDs: " + unique_(duplicate).join(", "));
  }
}

function findUniqueRow_(sheet, column, value) {
  if (!value || sheet.getLastRow() < 2) {
    return 0;
  }
  const values = sheet.getRange(2, column, sheet.getLastRow() - 1, 1).getValues().flat().map(String);
  const matches = [];
  values.forEach(function(item, index) {
    if (item === value) {
      matches.push(index + 2);
    }
  });
  return matches.length === 1 ? matches[0] : 0;
}

function changeLogContainsSubmission_(sheet, submissionId) {
  const column = headerMap_(sheet)["Submission ID"];
  if (!column || sheet.getLastRow() < 2) {
    return false;
  }
  return sheet.getRange(2, column, sheet.getLastRow() - 1, 1)
    .getValues().flat().map(String).indexOf(submissionId) !== -1;
}

function setChangeLogResult_(sheet, row, status, appliedAt, error) {
  const headers = headerMap_(sheet);
  sheet.getRange(row, headers["Apply Status"]).setValue(status);
  if (appliedAt !== "") {
    sheet.getRange(row, headers["Applied At"]).setValue(appliedAt);
  }
  sheet.getRange(row, headers["Error Message"]).setValue(error || "");
}

function responseValue_(response, header) {
  if (Object.prototype.hasOwnProperty.call(response, header)) {
    return response[header];
  }
  const trimmedHeader = String(header).trim();
  const match = Object.keys(response).find(function(key) {
    return String(key).trim() === trimmedHeader;
  });
  return match ? response[match] : "";
}

function canonicalCountry_(value) {
  const key = String(value || "").trim().toLowerCase();
  const aliases = {
    "papua new guinea (png)": "papua new guinea",
    "png": "papua new guinea",
    "republic of korea": "republic of korea (rok)",
    "rok": "republic of korea (rok)",
    "dpr korea": "north korea (dprk)",
    "viet nam": "vietnam",
    "united republic of tanzania (zanzibar)": "united republic of tanzania (zamzibar)"
  };
  return aliases[key] || key;
}

function caseBaseCountry_(country) {
  return String(country || "").split(" - ")[0].trim();
}

function blankObject_(headers) {
  const result = {};
  headers.forEach(function(header) { result[header] = ""; });
  return result;
}

function booleanValue_(value) {
  return value === true || String(value).toLowerCase() === "true";
}

function isBlank_(value) {
  return value === null || typeof value === "undefined" || String(value).trim() === "";
}

function unique_(values) {
  return values.filter(function(value, index) { return values.indexOf(value) === index; });
}
