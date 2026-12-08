/* global d3, topojson */
(function () {
  "use strict";

  const WORLD_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json";
  const TOPOJSON_URL = "https://cdn.jsdelivr.net/npm/topojson-client@3/dist/topojson-client.min.js";
  const DESKTOP = "(min-width: 1280px)";
  const aliases = {
    "cabo verde": "cape verde",
    "central african republic": "central african rep",
    "cote d ivoire": "ivory coast",
    "democratic republic of the congo": "dem rep congo",
    "dominican republic": "dominican rep",
    "equatorial guinea": "eq guinea",
    "eswatini": "swaziland",
    "lao pdr": "laos",
    "north korea dprk": "north korea",
    "papua new guinea": "papua new guinea",
    "republic of korea rok": "south korea",
    "solomon islands": "solomon is",
    "south sudan": "s sudan",
    "united republic of tanzania zamzibar": "tanzania",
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

  function ensureTopojson() {
    if (window.topojson) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = TOPOJSON_URL;
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  function positionContactCard() {
    const panel = document.querySelector("[data-profile-contact]");
    const fallback = document.querySelector("[data-profile-contribute-fallback]");
    if (!panel && !fallback) return;
    const margin = document.getElementById("quarto-margin-sidebar");
    const desktop = window.matchMedia(DESKTOP).matches &&
      !document.body.classList.contains("vivax-mobile-device");

    if (panel) {
      let marker = document.getElementById("country-contact-origin");
      if (!marker) {
        marker = document.createElement("span");
        marker.id = "country-contact-origin";
        marker.hidden = true;
        panel.before(marker);
      }
      if (desktop && margin) {
        margin.append(panel);
        panel.classList.add("country-contact-panel--margin");
      } else {
        marker.after(panel);
        panel.classList.remove("country-contact-panel--margin");
      }
    }

    if (fallback && desktop && margin) {
      margin.append(fallback);
    } else if (fallback) {
      const titleBlock = document.getElementById("title-block-header");
      if (titleBlock) titleBlock.after(fallback);
    }
  }

  function configureMapReturn() {
    const link = document.querySelector("[data-profile-map-return]");
    if (!link) return;
    const row = link.closest("p");
    if (row) {
      row.classList.add("profile-map-return-row");
      row.hidden = true;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("from") !== "map") return;

    link.hidden = false;
    if (row) row.hidden = false;
    link.href = "../map.html";
    const titleBlock = document.getElementById("title-block-header");
    if (titleBlock) titleBlock.before(row || link);

    link.addEventListener("click", (event) => {
      let referrer;
      try {
        referrer = document.referrer ? new URL(document.referrer) : null;
      } catch (_error) {
        referrer = null;
      }
      if (
        referrer &&
        referrer.origin === window.location.origin &&
        /\/map\.html$/.test(referrer.pathname)
      ) {
        event.preventDefault();
        window.history.back();
      }
    });
  }

  async function drawLocator(locator) {
    const svgElements = locator.querySelectorAll("svg");
    if (!svgElements.length || typeof d3 === "undefined") return;
    const country = normaliseName(locator.dataset.country);
    const regionCountries = new Set(
      String(locator.dataset.regionCountries || "")
        .split("|")
        .map(normaliseName)
        .filter(Boolean)
    );
    try {
      await ensureTopojson();
      const world = await d3.json(WORLD_URL);
      const features = topojson.feature(world, world.objects.countries).features;
      const width = 360;
      const height = 185;
      const regionalFeatures = features.filter((feature) =>
        regionCountries.has(normaliseName(feature.properties.name))
      );

      svgElements.forEach((svgElement) => {
        const view = svgElement.dataset.locatorView || "global";
        const fittedFeatures = view === "region" && regionalFeatures.length
          ? regionalFeatures
          : features;
        const projection = d3.geoNaturalEarth1().fitExtent(
          [[10, 10], [width - 10, height - 10]],
          { type: "FeatureCollection", features: fittedFeatures }
        );
        const path = d3.geoPath(projection);
        const svg = d3.select(svgElement)
          .attr("viewBox", `0 0 ${width} ${height}`)
          .attr("preserveAspectRatio", "xMidYMid meet");
        svg.selectAll("path")
          .data(features)
          .join("path")
          .attr("d", path)
          .attr("class", (feature) => {
            const featureName = normaliseName(feature.properties.name);
            if (featureName === country) return "is-country";
            if (view === "region" && regionCountries.has(featureName)) return "is-region";
            return "is-context";
          });
      });
    } catch (error) {
      locator.classList.add("is-unavailable");
      console.error("Unable to draw the country locator map.", error);
    }
  }

  function init() {
    const locators = document.querySelectorAll(".country-profile-locator[data-country]");
    locators.forEach(drawLocator);
    configureMapReturn();
    positionContactCard();
    window.addEventListener("resize", positionContactCard);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
