const { DateTime } = luxon;

const GEOCODE_API_URL = "/api/geocode";
const WEATHER_API_URL = "/api/weather";
const YEARS_TO_COMPARE = 5;
const DAYS_TO_COMPARE = 7;
const REQUEST_CONCURRENCY = 7;

const form = document.querySelector("#location-form");
const addressInput = document.querySelector("#address");
const submitButton = document.querySelector("#submit-button");
const statusEl = document.querySelector("#status");
const resultsEl = document.querySelector("#results");
const resultsTitleEl = document.querySelector("#results-title");
const resultsSubtitleEl = document.querySelector("#results-subtitle");
const summaryGridEl = document.querySelector("#summary-grid");
const highCanvas = document.querySelector("#high-chart");
const lowCanvas = document.querySelector("#low-chart");

const palette = ["#0f766e", "#2563eb", "#d97706", "#7c3aed", "#be123c"];
let highChart;
let lowChart;

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function destroyChart(chart) {
  if (chart) {
    chart.destroy();
  }
}

async function geocodeAddress(address) {
  const url = new URL(GEOCODE_API_URL, window.location.origin);
  url.searchParams.set("q", address);

  const response = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error || "Geocoding failed.");
  }

  return payload;
}

async function fetchDayTemperatures(lat, lng, unixSeconds) {
  const response = await fetch(WEATHER_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lat,
      lng,
      unixSeconds,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error || "Weather lookup failed.");
  }

  return payload;
}

function buildComparisonDates(timezone) {
  const today = DateTime.now().setZone(timezone).startOf("day");
  const dates = [];

  for (let offset = DAYS_TO_COMPARE - 1; offset >= 0; offset -= 1) {
    dates.push(today.minus({ days: offset }));
  }

  return dates;
}

function sameCalendarDayInYear(date, year) {
  let target = date.set({ year });

  if (target.month !== date.month || target.day !== date.day) {
    target = date.set({ year, day: 28 });
  }

  return target;
}

async function mapWithConcurrency(items, concurrency, worker, onProgress) {
  const results = new Array(items.length);
  let nextIndex = 0;
  let completed = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
      completed += 1;
      if (onProgress) {
        onProgress(completed, items.length);
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => runWorker(),
  );
  await Promise.all(workers);
  return results;
}

function formatWeatherProgress(completed, total) {
  const percent = total === 0 ? 0 : Math.round((completed / total) * 100);
  return `Loading ${YEARS_TO_COMPARE} years of daily temperatures... ${percent}% complete (${completed} of ${total}).`;
}

async function loadComparison(address) {
  setStatus("Geocoding location...");
  const location = await geocodeAddress(address);
  const totalWeatherRequests = YEARS_TO_COMPARE * DAYS_TO_COMPARE;

  setStatus("Resolving local timezone...");
  const initialWeather = await fetchDayTemperatures(
    location.lat,
    location.lng,
    Math.floor(Date.now() / 1000),
  );
  const timezone = initialWeather.timezone || "UTC";
  const dates = buildComparisonDates(timezone);
  const currentYear = DateTime.now().setZone(timezone).year;
  const jobs = [];

  dates.forEach((date, dayIndex) => {
    for (let yearOffset = 0; yearOffset < YEARS_TO_COMPARE; yearOffset += 1) {
      const year = currentYear - yearOffset;
      const targetDate = sameCalendarDayInYear(date, date.year - yearOffset);
      jobs.push({
        dayIndex,
        date,
        year,
        unixSeconds: targetDate.set({ hour: 12 }).toSeconds(),
      });
    }
  });

  setStatus(formatWeatherProgress(0, totalWeatherRequests));

  const readings = await mapWithConcurrency(
    jobs,
    REQUEST_CONCURRENCY,
    async (job) => {
      const weather = await fetchDayTemperatures(
        location.lat,
        location.lng,
        job.unixSeconds,
      );

      return {
        dayIndex: job.dayIndex,
        month: job.date.month,
        day: job.date.day,
        dayLabel: job.date.toFormat("MMM d"),
        year: job.year,
        high: weather.high,
        low: weather.low,
      };
    },
    (completed, total) => {
      setStatus(formatWeatherProgress(completed, total));
    },
  );

  const dayMap = new Map();

  for (const reading of readings) {
    if (!dayMap.has(reading.dayIndex)) {
      dayMap.set(reading.dayIndex, {
        dayIndex: reading.dayIndex,
        month: reading.month,
        day: reading.day,
        label: reading.dayLabel,
        years: [],
      });
    }

    dayMap.get(reading.dayIndex).years.push({
      year: reading.year,
      high: reading.high,
      low: reading.low,
    });
  }

  const days = [...dayMap.values()]
    .toSorted((left, right) => left.dayIndex - right.dayIndex)
    .map((day) => ({
      ...day,
      years: day.years.toSorted((left, right) => right.year - left.year),
    }));

  const yearSummaries = Array.from({ length: YEARS_TO_COMPARE }, (_, index) => {
    const year = currentYear - index;
    const yearReadings = readings.filter((reading) => reading.year === year);
    const highAverage =
      yearReadings.reduce((sum, reading) => sum + reading.high, 0) /
      yearReadings.length;
    const lowAverage =
      yearReadings.reduce((sum, reading) => sum + reading.low, 0) /
      yearReadings.length;

    return {
      year,
      highAverage: Number(highAverage.toFixed(1)),
      lowAverage: Number(lowAverage.toFixed(1)),
    };
  });

  return {
    location,
    timezone,
    days,
    yearSummaries,
    rangeLabel: `${dates[0].toFormat("MMM d")} through ${dates
      .at(-1)
      .toFormat("MMM d")}`,
  };
}

function buildDatasets(days, valueKey) {
  const years = [
    ...new Set(days.flatMap((day) => day.years.map((entry) => entry.year))),
  ].toSorted((left, right) => right - left);

  return years.map((year, index) => ({
    label: String(year),
    data: days.map((day) => {
      const match = day.years.find((entry) => entry.year === year);
      return match && Number.isFinite(match[valueKey]) ? match[valueKey] : null;
    }),
    borderColor: palette[index % palette.length],
    backgroundColor: palette[index % palette.length],
    borderWidth: index === 0 ? 3 : 2,
    pointRadius: index === 0 ? 4 : 3,
    tension: 0.25,
  }));
}

function renderChart(canvas, label, days, valueKey) {
  const labels = days.map((day) => day.label);
  const datasets = buildDatasets(days, valueKey);

  return new Chart(canvas, {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      resizeDelay: 200,
      interaction: {
        mode: "index",
        intersect: false,
      },
      plugins: {
        legend: {
          position: "bottom",
        },
        tooltip: {
          callbacks: {
            label(context) {
              const value = context.parsed.y;
              if (typeof value !== "number" || Number.isNaN(value)) {
                return `${context.dataset.label}: n/a`;
              }
              return `${context.dataset.label}: ${value}°F`;
            },
          },
        },
      },
      scales: {
        y: {
          title: {
            display: true,
            text: `${label} (°F)`,
          },
        },
      },
    },
  });
}

function renderCharts(days) {
  destroyChart(highChart);
  destroyChart(lowChart);
  highChart = null;
  lowChart = null;

  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      highChart = renderChart(highCanvas, "High", days, "high");
      lowChart = renderChart(lowCanvas, "Low", days, "low");
      resolve();
    });
  });
}

function renderSummary(yearSummaries) {
  const cards = yearSummaries.map((summary, index) => {
    const card = document.createElement("article");
    card.className = index === 0 ? "summary-item current" : "summary-item";

    const yearEl = document.createElement("span");
    yearEl.textContent = String(summary.year);

    const highEl = document.createElement("strong");
    highEl.textContent = `${summary.highAverage}°F high`;

    const lowEl = document.createElement("strong");
    lowEl.textContent = `${summary.lowAverage}°F low`;

    card.append(yearEl, highEl, lowEl);
    return card;
  });

  summaryGridEl.replaceChildren(...cards);
}

function renderResults(payload) {
  resultsEl.classList.remove("hidden");
  resultsTitleEl.textContent = payload.location.label;
  resultsSubtitleEl.textContent = `Seven-day window: ${payload.rangeLabel}. Times are grouped by ${payload.timezone}.`;
  renderSummary(payload.yearSummaries);
  return renderCharts(payload.days);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const address = addressInput.value.trim();
  if (!address) {
    addressInput.setAttribute("aria-invalid", "true");
    setStatus("Enter a location to compare.", true);
    addressInput.focus();
    return;
  }

  addressInput.removeAttribute("aria-invalid");
  submitButton.disabled = true;
  setStatus("Geocoding location...");

  try {
    const payload = await loadComparison(address);
    await renderResults(payload);
    setStatus("Comparison ready.");
  } catch (error) {
    resultsEl.classList.add("hidden");
    setStatus(error.message, true);
  } finally {
    submitButton.disabled = false;
  }
});

addressInput.addEventListener("input", () => {
  if (addressInput.value.trim()) {
    addressInput.removeAttribute("aria-invalid");
  }
});
