/* global d3, topojson */
(function () {
  "use strict";

  const WORLD_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json";
  const NO_DATA = "Not reported";
  const NON_ENDEMIC = "Not currently or previously vivax endemic";
  const OUTSIDE_LABEL = "Outside current repository scope";
  const MUTED = "#d9d5cc";
  const OUTSIDE = "#ebe7df";
  const PALETTE = [
    "#0d4f4f", "#c0521b", "#d9a36a", "#497f8c", "#8b5e83",
    "#6e8244", "#b66b55", "#49657b", "#9a7b3f", "#765b45",
  ];

  const metricLabels = {
    radical_cure_policy: "Radical-cure treatment policy",
    treatment_implementation: "Treatment implementation",
    treatment_policy_implementation: "Treatment policy + implementation",
    g6pd_policy: "G6PD-testing policy",
    g6pd_implementation: "G6PD-testing implementation",
    g6pd_policy_implementation: "G6PD policy + implementation",
    first_line: "First-line schizontocidal treatment",
    second_line: "Second-line schizontocidal treatment",
  };

  const aliases = {
    "bolivia plurinational state of": "bolivia",
    "brunei darussalam": "brunei",
    "cabo verde": "cape verde",
    "central african republic": "central african rep",
    "cote d ivoire": "ivory coast",
    "democratic republic of the congo": "dem rep congo",
    "dominican republic": "dominican rep",
    "equatorial guinea": "eq guinea",
    "eswatini": "swaziland",
    "iran islamic republic of": "iran",
    "lao pdr": "laos",
    "north korea dprk": "north korea",
    "republic of korea rok": "south korea",
    "russian federation": "russia",
    "sao tome and principe": "sao tome and principe",
    "solomon islands": "solomon is",
    "south sudan": "s sudan",
    "syrian arab republic": "syria",
    "united republic of tanzania zamzibar": "tanzania",
    "venezuela bolivarian republic of": "venezuela",
    "vietnam": "viet nam",
  };

  function normaliseName(value) {
    const clean = String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    return aliases[clean] || clean;
  }

  function slugify(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function display(value) {
    const clean = String(value == null ? "" : value).trim();
    return clean || NO_DATA;
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function categoryColors(categories, metric) {
    const colors = new Map();
    if (categories.includes(NON_ENDEMIC)) colors.set(NON_ENDEMIC, MUTED);
    if (metric.endsWith("policy_implementation")) {
      colors.set("Policy present · implemented", "#0d4f4f");
      colors.set("Policy present · partial / planned", "#d9a36a");
      colors.set("Policy present · not implemented", "#c0521b");
      colors.set("Policy present · implementation unclear", "#8b5e83");
      colors.set("Policy and practice aligned · not adopted", "#6e8244");
      colors.set("Implementation reported · policy unclear", "#497f8c");
      colors.set("Implementation reported · policy does not adopt", "#b66b55");
      colors.set("Insufficient data", MUTED);
      return colors;
    }
    if (metric === "g6pd_implementation" || metric === "treatment_implementation") {
      colors.set("Implemented", "#0d4f4f");
      colors.set("Partial / planned", "#d9a36a");
      colors.set("Not implemented", "#c0521b");
      colors.set("Other / unclear", "#8b5e83");
      colors.set(NO_DATA, MUTED);
      return colors;
    }
    categories.forEach((category, index) => {
      colors.set(
        category,
        [NO_DATA, NON_ENDEMIC].includes(category) ? MUTED : PALETTE[index % PALETTE.length]
      );
    });
    return colors;
  }

  function combinedCategory(policy, implementation, type) {
    const policyValue = display(policy);
    const implementationValue = display(implementation);
    const policyNotAdopted = type === "g6pd"
      ? policyValue === "Testing not required"
      : policyValue === "No primaquine";
    const policyUnclear = policyValue === NO_DATA ||
      policyValue === "Other policy" ||
      policyValue === "Policy unclear / not explicit";
    const policyPresent = !policyNotAdopted && !policyUnclear;
    const implemented = implementationValue === "Implemented";
    const partial = implementationValue === "Partial / planned";
    const notImplemented = implementationValue === "Not implemented";

    if (policyPresent && implemented) return "Policy present · implemented";
    if (policyPresent && partial) return "Policy present · partial / planned";
    if (policyPresent && notImplemented) return "Policy present · not implemented";
    if (policyPresent) return "Policy present · implementation unclear";
    if (policyNotAdopted && (implemented || partial)) {
      return "Implementation reported · policy does not adopt";
    }
    if (policyNotAdopted && (notImplemented || implementationValue === NO_DATA)) {
      return "Policy and practice aligned · not adopted";
    }
    if (policyUnclear && (implemented || partial)) {
      return "Implementation reported · policy unclear";
    }
    return "Insufficient data";
  }

  function detailItem(label, value, highlighted) {
    return `<div${highlighted ? ' class="is-highlighted"' : ""}><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(display(value))}</dd></div>`;
  }

  function init() {
    const dataElement = document.getElementById("policy-map-data");
    const svgElement = document.getElementById("policy-map");
    if (!dataElement || !svgElement || typeof d3 === "undefined" || typeof topojson === "undefined") return;

    const payload = JSON.parse(dataElement.textContent);
    const rows = payload.countries || [];
    const treatments = payload.treatments || [];
    const byCountry = new Map(rows.map((row) => [normaliseName(row.country), row]));
    const treatmentLookup = new Map(
      treatments.map((row) => [`${normaliseName(row.country)}|${row.patient_group}`, row])
    );
    const countriesWithPatientScenarios = new Set(
      treatments.map((row) => normaliseName(row.country))
    );
    const NOT_DIFFERENTIATED = "Policy not differentiated by G6PD category";
    const NO_SELECTED_POLICY = "No policy recorded for the selected G6PD category";

    const metricSelect = document.getElementById("policy-map-metric");
    const patientSelect = document.getElementById("policy-map-patient");
    const patientControl = document.getElementById("policy-map-patient-control");
    const regionSelect = document.getElementById("policy-map-region");
    const healthSelect = document.getElementById("policy-map-health");
    const healthControl = document.getElementById("policy-map-health-control");
    const endemicitySelect = document.getElementById("policy-map-endemicity");
    const regimenSelect = document.getElementById("policy-map-regimen");
    const regimenControl = document.getElementById("policy-map-regimen-control");
    const regimenScopeSelect = document.getElementById("policy-map-regimen-scope");
    const regimenScopeControl = document.getElementById("policy-map-regimen-scope-control");
    const resetButton = document.getElementById("policy-map-reset");
    const legend = document.getElementById("policy-map-legend");
    const details = document.getElementById("policy-map-details");
    const tooltip = document.getElementById("policy-map-tooltip");
    const status = document.getElementById("policy-map-status");

    (payload.regions || []).forEach((region) => {
      regionSelect.add(new Option(region, region));
    });
    (payload.health_levels || []).forEach((level) => {
      healthSelect.add(new Option(level, level));
    });
    (payload.endemicity_levels || []).forEach((level) => {
      endemicitySelect.add(new Option(level, level));
    });
    (payload.regimen_levels || []).forEach((regimen) => {
      regimenSelect.add(new Option(regimen, regimen));
    });

    const svg = d3.select(svgElement);
    const root = svg.append("g");
    let features = [];
    let paths;
    let selectedKey = null;

    const zoom = d3.zoom()
      .scaleExtent([1, 7])
      .on("zoom", (event) => root.attr("transform", event.transform));
    svg.call(zoom);

    function usesPatientScenarioMetric() {
      return ["radical_cure_policy", "treatment_policy_implementation"].includes(metricSelect.value);
    }

    function hasRecordedOverallPolicy(row) {
      return display(row.treatment_policy_overall) !== NO_DATA;
    }

    function hasSelectedPatientPolicy(row) {
      if (!usesPatientScenarioMetric()) return true;
      const countryKey = normaliseName(row.country);
      if (patientSelect.value === NOT_DIFFERENTIATED) {
        return !countriesWithPatientScenarios.has(countryKey) && hasRecordedOverallPolicy(row);
      }
      return treatmentLookup.has(`${countryKey}|${patientSelect.value}`);
    }

    function selectedPatientPolicy(row) {
      if (!usesPatientScenarioMetric()) return "";
      if (!hasSelectedPatientPolicy(row)) return NO_SELECTED_POLICY;
      if (patientSelect.value === NOT_DIFFERENTIATED) {
        return display(row.treatment_policy_overall);
      }
      return treatmentLookup.get(`${normaliseName(row.country)}|${patientSelect.value}`)?.radical_cure_policy;
    }

    function selectedPatientRegimens(row) {
      if (!usesPatientScenarioMetric()) return "";
      if (!hasSelectedPatientPolicy(row)) return "";
      if (patientSelect.value === NOT_DIFFERENTIATED) {
        return String(row.regimen_options || "");
      }
      return String(
        treatmentLookup.get(`${normaliseName(row.country)}|${patientSelect.value}`)?.regimen_options || ""
      );
    }

    function regimenPolicyMatches(row) {
      const selectedRegimen = regimenSelect.value;
      if (!selectedRegimen) return [];

      const countryKey = normaliseName(row.country);
      const includesRegimen = (value) => String(value || "")
        .split("|")
        .filter(Boolean)
        .includes(selectedRegimen);
      let matches;

      if (regimenScopeSelect.value === "patient") {
        if (patientSelect.value === NOT_DIFFERENTIATED) {
          matches = [];
        } else {
          const treatment = treatmentLookup.get(`${countryKey}|${patientSelect.value}`);
          matches = treatment && includesRegimen(treatment.regimen_options)
            ? [treatment]
            : [];
        }
      } else {
        matches = treatments.filter((treatment) =>
          normaliseName(treatment.country) === countryKey &&
          includesRegimen(treatment.regimen_options)
        );
      }

      if (!matches.length && includesRegimen(row.regimen_options)) {
        return [{
          patient_group: NOT_DIFFERENTIATED,
          radical_cure_policy: row.treatment_policy_overall,
        }];
      }

      return matches;
    }

    function regimenPolicySummary(row) {
      const summaries = regimenPolicyMatches(row).map((match) =>
        `${display(match.patient_group)} — ${display(match.radical_cure_policy)}`
      );
      return [...new Set(summaries)].join("; ");
    }

    function categoryFor(row) {
      const metric = metricSelect.value;
      if (usesPatientScenarioMetric() && !hasSelectedPatientPolicy(row)) {
        return NO_SELECTED_POLICY;
      }
      if (row.vivax_endemicity === "No") return NON_ENDEMIC;
      if (metric === "radical_cure_policy") {
        return selectedPatientPolicy(row);
      }
      if (metric === "treatment_policy_implementation") {
        const policy = selectedPatientPolicy(row);
        return combinedCategory(policy, row.treatment_implementation, "treatment");
      }
      if (metric === "g6pd_policy_implementation") {
        return combinedCategory(row.g6pd_policy, row.g6pd_implementation, "g6pd");
      }
      return display(row[metric]);
    }

    function selectedMetricLabel() {
      const label = metricLabels[metricSelect.value];
      if (usesPatientScenarioMetric()) {
        return `${label} — ${patientSelect.value}`;
      }
      return label;
    }

    function healthLevelFor(row) {
      if (["g6pd_implementation", "g6pd_policy_implementation"].includes(metricSelect.value)) {
        return display(row.g6pd_health_level);
      }
      if (["treatment_implementation", "treatment_policy_implementation"].includes(metricSelect.value)) {
        return display(row.treatment_health_level);
      }
      return "";
    }

    function resize() {
      const width = Math.max(480, svgElement.clientWidth || 800);
      const height = Math.max(420, svgElement.clientHeight || 560);
      svg.attr("viewBox", `0 0 ${width} ${height}`);
      const projection = d3.geoNaturalEarth1().fitExtent([[12, 12], [width - 12, height - 12]], {
        type: "FeatureCollection",
        features,
      });
      if (paths) paths.attr("d", d3.geoPath(projection));
    }

    function activeRows() {
      return rows.filter((row) => {
        if (regionSelect.value && row.region !== regionSelect.value) return false;
        if (endemicitySelect.value) {
          if (row.vivax_endemicity !== endemicitySelect.value) return false;
        } else if (!["Yes", "Previously"].includes(row.vivax_endemicity)) {
          return false;
        }
        const countryWideRegimen = Boolean(regimenSelect.value) &&
          regimenScopeSelect.value === "country";
        if (!countryWideRegimen && !hasSelectedPatientPolicy(row)) return false;
        if (regimenSelect.value) {
          const regimenSource = regimenScopeSelect.value === "patient"
            ? selectedPatientRegimens(row)
            : String(row.regimen_options || "");
          const regimens = regimenSource.split("|").filter(Boolean);
          if (!regimens.includes(regimenSelect.value)) return false;
        }
        if (healthSelect.value && healthLevelFor(row) !== healthSelect.value) return false;
        return true;
      });
    }

    function renderLegend(colors, counts) {
      const items = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      legend.innerHTML = `<span class="policy-map-legend__title">${escapeHtml(selectedMetricLabel())}</span>` +
        items.map(([category, count]) => `
          <div class="policy-map-legend__item">
            <span class="policy-map-legend__swatch" style="background:${colors.get(category) || MUTED}"></span>
            <span>${escapeHtml(category)}</span>
            <span class="policy-map-legend__count">${count}</span>
          </div>`).join("") + `
          <div class="policy-map-legend__item policy-map-legend__item--scope">
            <span class="policy-map-legend__swatch" style="background:${OUTSIDE}"></span>
            <span>${escapeHtml(OUTSIDE_LABEL)}</span>
          </div>`;
    }

    function updateConditionalControls() {
      const metric = metricSelect.value;
      patientControl.hidden = !["radical_cure_policy", "treatment_policy_implementation"].includes(metric);
      regimenControl.hidden = !["radical_cure_policy", "treatment_policy_implementation"].includes(metric);
      regimenScopeControl.hidden = regimenControl.hidden;
      healthControl.hidden = ![
        "g6pd_implementation",
        "g6pd_policy_implementation",
        "treatment_implementation",
        "treatment_policy_implementation",
      ].includes(metric);
      if (healthControl.hidden) healthSelect.value = "";
    }

    function updateMap() {
      if (!paths) return;
      updateConditionalControls();
      const metric = metricSelect.value;
      const active = activeRows();
      const activeKeys = new Set(active.map((row) => normaliseName(row.country)));
      const categories = [...new Set(active.map(categoryFor))];
      const colors = categoryColors(categories, metric);
      const counts = new Map();
      active.forEach((row) => {
        const category = categoryFor(row);
        counts.set(category, (counts.get(category) || 0) + 1);
      });

      paths
        .classed("has-data", (feature) => byCountry.has(normaliseName(feature.properties.name)))
        .classed("is-selected", (feature) => normaliseName(feature.properties.name) === selectedKey)
        .attr("fill", (feature) => {
          const key = normaliseName(feature.properties.name);
          const row = byCountry.get(key);
          if (!row) return OUTSIDE;
          if (!activeKeys.has(key)) return MUTED;
          return colors.get(categoryFor(row)) || MUTED;
        })
        .attr("opacity", (feature) => {
          const key = normaliseName(feature.properties.name);
          return byCountry.has(key) && !activeKeys.has(key) ? 0.28 : 1;
        });

      renderLegend(colors, counts);
      if (selectedKey && byCountry.has(selectedKey)) showDetails(byCountry.get(selectedKey));
    }

    function showTooltip(event, row) {
      const regimenPolicy = regimenPolicySummary(row);
      if (regimenSelect.value && regimenPolicy) {
        tooltip.innerHTML = `<strong>${escapeHtml(row.country)}</strong>` +
          `<span class="policy-map-tooltip__line"><b>Selected regimen:</b> ${escapeHtml(regimenSelect.value)}</span>` +
          `<span class="policy-map-tooltip__line"><b>Policy by G6PD group:</b> ${escapeHtml(regimenPolicy)}</span>`;
        tooltip.hidden = false;
        tooltip.style.left = `${event.clientX + 14}px`;
        tooltip.style.top = `${event.clientY + 14}px`;
        return;
      }
      const policyValue = usesPatientScenarioMetric() && !hasSelectedPatientPolicy(row)
        ? NO_SELECTED_POLICY
        : categoryFor(row);
      tooltip.innerHTML = `<strong>${escapeHtml(row.country)}</strong>` +
        `${escapeHtml(selectedMetricLabel())}: ${escapeHtml(policyValue)}`;
      tooltip.hidden = false;
      tooltip.style.left = `${event.clientX + 14}px`;
      tooltip.style.top = `${event.clientY + 14}px`;
    }

    function showDetails(row) {
      const selectedLabel = selectedMetricLabel();
      const regimenPolicy = regimenPolicySummary(row);
      const regimenDetails = regimenSelect.value && regimenPolicy
        ? detailItem("Selected regimen", regimenSelect.value, true) +
          detailItem("Policy for selected regimen by G6PD group", regimenPolicy, true)
        : "";
      details.innerHTML = `
        <button class="policy-map-details__close" type="button" aria-label="Close country details">×</button>
        <span class="policy-map-details__eyebrow">${escapeHtml(row.region || "Country details")}</span>
        <h2>${escapeHtml(row.country)}</h2>
        <p>${escapeHtml(display(row.who_region))}</p>
        <dl class="policy-map-detail-list">
          ${regimenDetails}
          ${detailItem(selectedLabel, categoryFor(row), !regimenDetails)}
          ${detailItem("Vivax endemicity", row.vivax_endemicity)}
          ${detailItem("2023 case numbers", row.cases_2023)}
          ${detailItem("First-line schizontocidal treatment", row.first_line)}
          ${detailItem("Second-line schizontocidal treatment", row.second_line)}
          ${detailItem("Available radical-cure regimens", String(row.regimen_options || "").split("|").join("; "))}
          ${usesPatientScenarioMetric() ? detailItem("Regimens for selected G6PD group (NEW)", selectedPatientRegimens(row).split("|").filter(Boolean).join("; ")) : ""}
          ${detailItem("G6PD testing in guidelines", row.g6pd_guidelines_summary)}
          ${detailItem("G6PD testing implemented", row.g6pd_implementation_summary)}
          ${detailItem("Type of G6PD testing", row.g6pd_type)}
          ${detailItem("Programme phase", row.program_phase)}
          ${detailItem("Last policy update", row.last_policy_update)}
        </dl>
        <a class="policy-map-profile-link" href="profiles/${slugify(row.country)}.html?from=map">View country profile</a>`;
      details.classList.add("is-open");
    }

    function emptyDetails() {
      details.innerHTML = `
        <button class="policy-map-details__close" type="button" aria-label="Close country details">×</button>
        <div class="policy-map-details__empty">
          <span class="policy-map-details__eyebrow">Country details</span>
          <h2>Select a country</h2>
          <p>Hover over a coloured country for a quick summary, or select it to keep the full details open here.</p>
        </div>`;
      details.classList.remove("is-open");
    }

    d3.json(WORLD_URL).then((world) => {
      features = topojson.feature(world, world.objects.countries).features;
      paths = root.selectAll("path")
        .data(features)
        .join("path")
        .attr("class", "policy-map-country")
        .attr("tabindex", (feature) => byCountry.has(normaliseName(feature.properties.name)) ? 0 : null)
        .attr("aria-label", (feature) => feature.properties.name)
        .on("mouseenter mousemove", (event, feature) => {
          const row = byCountry.get(normaliseName(feature.properties.name));
          if (row) showTooltip(event, row);
        })
        .on("mouseleave", () => { tooltip.hidden = true; })
        .on("click", (event, feature) => {
          const key = normaliseName(feature.properties.name);
          const row = byCountry.get(key);
          if (!row) return;
          selectedKey = key;
          showDetails(row);
          updateMap();
          event.stopPropagation();
        })
        .on("keydown", (event, feature) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          const key = normaliseName(feature.properties.name);
          const row = byCountry.get(key);
          if (!row) return;
          selectedKey = key;
          showDetails(row);
          updateMap();
        });

      resize();
      updateConditionalControls();
      updateMap();
      status.hidden = true;
    }).catch((error) => {
      status.textContent = "The country boundary file could not be loaded. Check your internet connection and reload the page.";
      status.hidden = false;
      console.error(error);
    });

    [metricSelect, patientSelect, regionSelect, healthSelect, endemicitySelect, regimenSelect, regimenScopeSelect].forEach((control) => {
      control.addEventListener("change", updateMap);
    });

    resetButton.addEventListener("click", () => {
      metricSelect.value = "radical_cure_policy";
      patientSelect.value = "G6PD normal";
      regionSelect.value = "";
      healthSelect.value = "";
      endemicitySelect.value = "";
      regimenSelect.value = "";
      regimenScopeSelect.value = "country";
      selectedKey = null;
      tooltip.hidden = true;
      svg.transition().duration(300).call(zoom.transform, d3.zoomIdentity);
      emptyDetails();
      updateMap();
    });

    details.addEventListener("click", (event) => {
      if (!event.target.closest(".policy-map-details__close")) return;
      selectedKey = null;
      emptyDetails();
      updateMap();
    });

    let resizeTimer;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 150);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
