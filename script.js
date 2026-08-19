(function () {
  "use strict";

  /* =============================================
     NEXSIM DASHBOARD — script.js
     ============================================= */

  // ── CONSTANTS ──────────────────────────────────
  const SUPABASE_URL      = "https://bixaaprbrguttirfqlcl.supabase.co";
  const SUPABASE_ANON_KEY = "sb_publishable_kGu3-ED_p6s0y4DoZthlSA_8LNJlc8H";
  const DAILY_TARGET_BASE = 200; // target orders per rep per month (editable)
  const PAGE_SIZE         = 1000; // Supabase max rows per request

  const AVATAR_COLORS = [
    "#F97316","#8B5CF6","#06B6D4","#22C55E","#EC4899",
    "#F59E0B","#3B82F6","#EF4444","#14B8A6","#A855F7"
  ];
  const MONTH_NAMES = [
    "January","February","March","April","May","June",
    "July","August","September","October","November","December"
  ];
  const MONTH_SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

  // ── SUPABASE CLIENT ─────────────────────────────
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  // ── STATE ──────────────────────────────────────
  let allOrders    = [];
  let destMap      = new Map();
  let dailyChart   = null;
  let monthlyChart = null;
  let _lastLeaderboardRows = [];

  // ── HELPERS ────────────────────────────────────

  /** Safely parse "YYYY-MM-DD..." -> new Date(y, m-1, d) — no timezone shift */
  function parseDate(str) {
    if (!str) return null;
    const m = String(str).match(/(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3]);
  }

  /** Format Date as YYYY-MM-DD */
  function fmtYMD(d) {
    const y  = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, "0");
    const da = String(d.getDate()).padStart(2, "0");
    return `${y}-${mo}-${da}`;
  }

  /** Indian currency shorthand: 1234567 -> ₹12.35L */
  function fmtRev(n) {
    if (n == null || isNaN(n)) return "₹0";
    if (n >= 100000) return "₹" + (n / 100000).toFixed(2) + "L";
    if (n >= 1000)   return "₹" + (n / 1000).toFixed(2) + "K";
    return "₹" + Number(n).toFixed(0);
  }

  /** Initials from full name */
  function initials(name) {
    if (!name || !name.trim()) return "?";
    const parts = name.trim().split(/\s+/);
    return parts.length >= 2
      ? (parts[0][0] + parts[1][0]).toUpperCase()
      : name.trim().slice(0, 2).toUpperCase();
  }

  /** Deterministic avatar color from name */
  function avatarColor(name) {
    let h = 0;
    for (let i = 0; i < (name || "").length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
    return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
  }

  /** Deterministic flag-placeholder color from name */
  function destColor(name) {
    let h = 0;
    for (let i = 0; i < (name || "").length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
    const p = ["#F97316","#8B5CF6","#06B6D4","#22C55E","#F59E0B","#3B82F6"];
    return p[Math.abs(h) % p.length];
  }

  /** Count-up animation (~800 ms ease-out cubic) */
  function countUp(el, target, duration) {
    if (!el) return;
    duration = duration || 800;
    const start = performance.now();
    const from  = parseFloat(el.textContent.replace(/[^\d.]/g, "")) || 0;
    function step(now) {
      const p    = Math.min((now - start) / duration, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      const val  = from + (target - from) * ease;
      el.textContent = Number.isInteger(target) ? Math.round(val) : val.toFixed(2);
      if (p < 1) requestAnimationFrame(step);
      else el.textContent = target;
    }
    requestAnimationFrame(step);
  }

  /** Escape HTML for safe innerHTML injection */
  function esc(s) {
    return String(s)
      .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
      .replace(/"/g,"&quot;");
  }

  /** Show dismissible error banner */
  function showError(msg) {
    document.getElementById("error-message").textContent = msg;
    document.getElementById("error-banner").classList.remove("hidden");
  }

  /** Get reference date from picker */
  function getRefDate() {
    const v = document.getElementById("ref-date").value;
    return v ? parseDate(v) : new Date();
  }

  // ── PAGINATED FETCH ─────────────────────────────
  /**
   * Fetch ALL rows from a Supabase table by walking through pages of PAGE_SIZE.
   * Supabase JS defaults to 1000-row limit; this loops until we have everything.
   */
  async function fetchAllRows(query) {
    const rows = [];
    let offset = 0;
    while (true) {
      const { data, error } = await query(offset, PAGE_SIZE);
      if (error) throw new Error(error.message);
      if (!data || data.length === 0) break;
      rows.push(...data);
      if (data.length < PAGE_SIZE) break; // last page
      offset += PAGE_SIZE;
    }
    return rows;
  }

  // ── DATA FETCH & NORMALIZE ─────────────────────
  async function fetchAll() {
    // Parallel: fetch users, products, destinations (all small enough for one page)
    // Orders need pagination — 8 000+ rows in this DB
    const [usersData, productsData, destData, ordersData] = await Promise.all([
      fetchAllRows((off, lim) =>
        sb.from("users")
          .select("user_id,name")
          .range(off, off + lim - 1)
      ),
      fetchAllRows((off, lim) =>
        sb.from("products")
          .select('prod_id,"allocatedDestinations","coverageDestinations"')
          .range(off, off + lim - 1)
      ),
      fetchAllRows((off, lim) =>
        sb.from("destinations")
          .select("destination_id,destination_name,flag_path")
          .range(off, off + lim - 1)
      ),
      fetchAllRows((off, lim) =>
        sb.from("orders")
          .select("order_no,order_date_time,product_id,amount,created_by")
          .range(off, off + lim - 1)
      ),
    ]);

    // ── BUILD LOOKUPS ──
    const userMap = new Map(usersData.map(u => [u.user_id, u.name ? u.name.trim() : ""]));
    const prodMap = new Map(productsData.map(p => [p.prod_id, p]));

    destMap.clear();
    for (const d of destData) {
      const id = String(d.destination_id || "").trim();
      if (id) {
        destMap.set(id, {
          name: (d.destination_name || "").trim(),
          flag: (d.flag_path || "").trim(),
        });
      }
    }

    // Resolve comma-separated destination IDs -> names
    function resolveDestinations(csvStr) {
      if (!csvStr) return [];
      return csvStr.split(",")
        .map(s => s.trim())
        .filter(Boolean)
        .map(id => {
          const entry = destMap.get(id);
          return entry ? entry.name : id;
        });
    }

    // Normalize & join every order
    allOrders = ordersData
      .map(o => {
        const prod  = prodMap.get(o.product_id) || {};
        const dests = resolveDestinations(
          prod["allocatedDestinations"] || prod["coverageDestinations"] || ""
        );
        const repName = userMap.get(o.created_by) || ("Rep#" + o.created_by);
        return {
          id:           o.order_no,
          date:         parseDate(o.order_date_time),
          amount:       Number(o.amount) || 0,
          rep:          repName,
          repId:        o.created_by,
          productId:    o.product_id,
          destinations: dests.length ? dests : ["Unknown"],
        };
      })
      .filter(o => o.date !== null);

    // ── AUTO-SET DATE PICKER to latest date in the dataset ──
    // (avoids "today" being far beyond the data range -> all zeros)
    if (allOrders.length) {
      let latestDate = allOrders[0].date;
      for (const o of allOrders) {
        if (o.date > latestDate) latestDate = o.date;
      }
      const picker = document.getElementById("ref-date");
      // Only override if picker is still showing today (initial load)
      // so manual changes are not clobbered on a hypothetical re-fetch
      const pickerDate = parseDate(picker.value);
      const today = new Date();
      if (
        !pickerDate ||
        (pickerDate.getFullYear() === today.getFullYear() &&
         pickerDate.getMonth()   === today.getMonth()    &&
         pickerDate.getDate()    === today.getDate())
      ) {
        picker.value = fmtYMD(latestDate);
      }
      // Always expose to calendar widget
      calState.latestDate = latestDate;
    }
  }

  // ── KPI CALCULATIONS ───────────────────────────
  function calcKPIs(refDate) {
    const y = refDate.getFullYear();
    const m = refDate.getMonth();
    const d = refDate.getDate();

    const pm = m === 0 ? 11 : m - 1;
    const py = m === 0 ? y - 1 : y;

    const todayOrders = allOrders.filter(o =>
      o.date.getFullYear() === y && o.date.getMonth() === m && o.date.getDate() === d
    );
    const mtdOrders = allOrders.filter(o =>
      o.date.getFullYear() === y && o.date.getMonth() === m && o.date.getDate() <= d
    );
    const prevSameOrders = allOrders.filter(o =>
      o.date.getFullYear() === py && o.date.getMonth() === pm && o.date.getDate() <= d
    );
    const prevMonthOrders = allOrders.filter(o =>
      o.date.getFullYear() === py && o.date.getMonth() === pm
    );

    const sum = arr => arr.reduce((a, o) => a + o.amount, 0);
    return {
      today:     { count: todayOrders.length,     rev: sum(todayOrders) },
      mtd:       { count: mtdOrders.length,       rev: sum(mtdOrders) },
      prevSame:  { count: prevSameOrders.length,  rev: sum(prevSameOrders) },
      prevMonth: { count: prevMonthOrders.length, rev: sum(prevMonthOrders) },
      month: m,
    };
  }

  function renderKPIs(kpis) {
    const { today, mtd, prevSame, prevMonth, month } = kpis;

    countUp(document.getElementById("kpi-today-orders"), today.count);
    document.getElementById("kpi-today-rev").textContent = fmtRev(today.rev) + " Revenue";

    document.getElementById("kpi-mtd-label").textContent = MONTH_NAMES[month] + " MTD";
    countUp(document.getElementById("kpi-mtd-orders"), mtd.count);
    document.getElementById("kpi-mtd-rev").textContent = fmtRev(mtd.rev) + " Revenue";

    countUp(document.getElementById("kpi-prev-same-orders"), prevSame.count);
    document.getElementById("kpi-prev-same-rev").textContent = fmtRev(prevSame.rev) + " Revenue";

    countUp(document.getElementById("kpi-prev-month-orders"), prevMonth.count);
    document.getElementById("kpi-prev-month-rev").textContent = fmtRev(prevMonth.rev) + " Revenue";

    ["kpi-today","kpi-mtd","kpi-prev-same","kpi-prev-month"].forEach(id => {
      document.getElementById(id).classList.remove("skeleton");
    });
  }

  // ── WALLET MODAL ────────────────────────────────
  function updateWalletValues(kpis) {
    document.getElementById("w-mtd-rev").textContent    = fmtRev(kpis.mtd.rev);
    document.getElementById("w-today-rev").textContent  = fmtRev(kpis.today.rev);
    document.getElementById("w-prev-rev").textContent   = fmtRev(kpis.prevMonth.rev);
    document.getElementById("w-mtd-orders").textContent   = kpis.mtd.count;
    document.getElementById("w-today-orders").textContent = kpis.today.count;
  }

  // ── LEADERBOARD ─────────────────────────────────
  function calcLeaderboard(refDate) {
    const y  = refDate.getFullYear();
    const m  = refDate.getMonth();
    const d  = refDate.getDate();
    const pm = m === 0 ? 11 : m - 1;
    const py = m === 0 ? y - 1 : y;

    const repMap = new Map();
    function getR(repId, repName) {
      if (!repMap.has(repId)) {
        repMap.set(repId, { repId, repName, dayCount:0, dayRev:0, mtdCount:0, mtdRev:0, pvCount:0 });
      }
      return repMap.get(repId);
    }

    for (const o of allOrders) {
      const r  = getR(o.repId, o.rep);
      const oy = o.date.getFullYear();
      const om = o.date.getMonth();
      const od = o.date.getDate();

      if (oy === y && om === m && od === d)  { r.dayCount++; r.dayRev += o.amount; }
      if (oy === y && om === m && od <= d)   { r.mtdCount++; r.mtdRev += o.amount; }
      if (oy === py && om === pm)            { r.pvCount++; }
    }

    return Array.from(repMap.values()).sort((a, b) => b.mtdCount - a.mtdCount);
  }

  function renderLeaderboard(rows) {
    const tbody = document.getElementById("leaderboard-body");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="8" style="padding:24px;text-align:center;color:#64748B;font-size:13px;">No data for this period.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map((r, i) => {
      const rank      = i + 1;
      const arpu      = r.mtdCount > 0 ? r.mtdRev / r.mtdCount : 0;
      const pct       = DAILY_TARGET_BASE > 0 ? (r.mtdCount / DAILY_TARGET_BASE) * 100 : 0;
      const fillPct   = Math.min(pct, 100).toFixed(1);
      const fillClass = pct >= 100 ? "green" : pct >= 50 ? "orange" : "purple";
      const ini       = initials(r.repName);
      const bg        = avatarColor(r.repName);
      return `<tr>
        <td><span class="rank-badge ${rank === 1 ? "gold" : ""}">${rank}</span></td>
        <td>
          <div class="rep-cell">
            <div class="rep-avatar" style="background:${bg}">${esc(ini)}</div>
            <span class="rep-name">${esc(r.repName)}</span>
          </div>
        </td>
        <td>
          <div class="day-cell">
            <span class="day-count">${r.dayCount}</span>
            <span class="day-rev">${fmtRev(r.dayRev)}</span>
          </div>
        </td>
        <td><span class="mtd-count">${r.mtdCount}</span></td>
        <td><span class="rev-cell">${fmtRev(r.mtdRev)}</span></td>
        <td><span class="arpu-cell">${fmtRev(arpu)}</span></td>
        <td>
          <div class="target-cell">
            <div class="target-bar-wrap">
              <div class="target-bar-track">
                <div class="target-bar-fill ${fillClass}" style="width:${fillPct}%"></div>
              </div>
              <span class="target-label">${Math.round(pct)}% | ${DAILY_TARGET_BASE}</span>
            </div>
          </div>
        </td>
        <td><span class="pv-cell">${r.pvCount}</span></td>
      </tr>`;
    }).join("");
  }

  // ── TOP DESTINATIONS ────────────────────────────
  function calcDestinations() {
    const countMap = new Map();
    for (const o of allOrders) {
      for (const d of o.destinations) {
        countMap.set(d, (countMap.get(d) || 0) + 1);
      }
    }
    return Array.from(countMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12);
  }

  function getFlagPath(destName) {
    for (const [, entry] of destMap) {
      if (entry.name === destName && entry.flag) return entry.flag;
    }
    return "";
  }

  function renderDestinations(entries) {
    const list = document.getElementById("destinations-list");
    if (!entries.length) {
      list.innerHTML = `<div style="padding:20px;color:#64748B;font-size:13px;text-align:center;">No destination data.</div>`;
      return;
    }
    list.innerHTML = entries.map(([name, count]) => {
      const flag  = getFlagPath(name);
      const short = name.length > 30 ? name.slice(0, 27) + "\u2026" : name;
      const col   = destColor(name);
      const ab    = esc((name || "??").slice(0, 2).toUpperCase());
      const flagHtml = flag
        ? `<img class="dest-flag" src="${esc(flag)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'"><div class="dest-flag-placeholder" style="background:${col};display:none">${ab}</div>`
        : `<div class="dest-flag-placeholder" style="background:${col}">${ab}</div>`;
      return `<div class="dest-item">
        ${flagHtml}
        <span class="dest-name" title="${esc(name)}">${esc(short)}</span>
        <span class="dest-badge">${count}</span>
      </div>`;
    }).join("");
  }

  // ── CHARTS ──────────────────────────────────────
  function makeGradient(ctx) {
    return function(context) {
      const chart = context.chart;
      const { ctx: c, chartArea } = chart;
      if (!chartArea) return "transparent";
      const grad = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
      grad.addColorStop(0, "rgba(249,115,22,0.22)");
      grad.addColorStop(1, "rgba(249,115,22,0.00)");
      return grad;
    };
  }

  function buildDataset(data, label, chartCtx) {
    return {
      label,
      data,
      borderColor: "#F97316",
      borderWidth: 2.5,
      tension: 0.35,
      pointRadius: 3,
      pointBackgroundColor: "#F97316",
      pointBorderColor: "#fff",
      pointBorderWidth: 1.5,
      fill: true,
      backgroundColor: makeGradient(chartCtx),
    };
  }

  const BASE_CHART_OPTIONS = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { intersect: false, mode: "index" },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: "#0F172A",
        titleColor: "#F8FAFC",
        bodyColor: "#94A3B8",
        padding: 12,
        cornerRadius: 8,
        displayColors: false,
      },
    },
    scales: {
      x: {
        grid: { color: "rgba(0,0,0,.05)" },
        ticks: { color: "#94A3B8", font: { size: 11 } },
      },
      y: {
        grid: { color: "rgba(0,0,0,.05)" },
        ticks: { color: "#94A3B8", font: { size: 11 }, maxTicksLimit: 6 },
        beginAtZero: true,
      },
    },
  };

  function renderDailyChart(refDate) {
    const y = refDate.getFullYear();
    const m = refDate.getMonth();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const labels = [], counts = [];
    for (let dd = 1; dd <= daysInMonth; dd++) {
      labels.push(String(dd).padStart(2, "0"));
      counts.push(allOrders.filter(o =>
        o.date.getFullYear() === y && o.date.getMonth() === m && o.date.getDate() === dd
      ).length);
    }
    const canvas = document.getElementById("daily-chart");
    const ctx = canvas.getContext("2d");
    if (dailyChart) { dailyChart.destroy(); dailyChart = null; }
    dailyChart = new Chart(ctx, {
      type: "line",
      data: { labels, datasets: [buildDataset(counts, "Orders", ctx)] },
      options: BASE_CHART_OPTIONS,
    });
  }

  function renderMonthlyChart(refDate) {
    const labels = [], counts = [];
    for (let i = 7; i >= 0; i--) {
      const d = new Date(refDate.getFullYear(), refDate.getMonth() - i, 1);
      const y = d.getFullYear(), m = d.getMonth();
      labels.push(`${MONTH_SHORT[m]} '${String(y).slice(2)}`);
      counts.push(allOrders.filter(o =>
        o.date.getFullYear() === y && o.date.getMonth() === m
      ).length);
    }
    const canvas = document.getElementById("monthly-chart");
    const ctx = canvas.getContext("2d");
    if (monthlyChart) { monthlyChart.destroy(); monthlyChart = null; }
    monthlyChart = new Chart(ctx, {
      type: "line",
      data: { labels, datasets: [buildDataset(counts, "Orders", ctx)] },
      options: BASE_CHART_OPTIONS,
    });
  }

  // ── CSV EXPORT ──────────────────────────────────
  function downloadCSV(rows) {
    const header = ["Rank","Rep","#DAY","#MTD","MTD_REV","ARPU","TARGET_%","#PV_MONTH"];
    const lines  = [header.join(",")];
    rows.forEach((r, i) => {
      const arpu = r.mtdCount > 0 ? r.mtdRev / r.mtdCount : 0;
      const pct  = DAILY_TARGET_BASE > 0 ? Math.round((r.mtdCount / DAILY_TARGET_BASE) * 100) : 0;
      lines.push([
        i + 1,
        `"${r.repName.replace(/"/g,'""')}"`,
        r.dayCount,
        r.mtdCount,
        r.mtdRev.toFixed(2),
        arpu.toFixed(2),
        pct,
        r.pvCount,
      ].join(","));
    });
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url  = URL.createObjectURL(blob);
    const a    = Object.assign(document.createElement("a"), { href: url, download: `nexsim_leaderboard_${fmtYMD(new Date())}.csv` });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // ── RENDER ALL ──────────────────────────────────
  function renderAll() {
    const ref  = getRefDate();
    const kpis = calcKPIs(ref);
    renderKPIs(kpis);
    updateWalletValues(kpis);

    _lastLeaderboardRows = calcLeaderboard(ref);
    renderLeaderboard(_lastLeaderboardRows);

    renderDestinations(calcDestinations());
    renderDailyChart(ref);
    renderMonthlyChart(ref);
  }

  // ── MODAL ───────────────────────────────────────
  function openModal()  {
    document.getElementById("modal-backdrop").classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }
  function closeModal() {
    document.getElementById("modal-backdrop").classList.add("hidden");
    document.body.style.overflow = "";
  }

  // ── CUSTOM CALENDAR WIDGET ──────────────────────
  const calState = {
    year:       0,
    month:      0,
    latestDate: null,   // set after fetchAll
  };

  /** Build a Set of "YYYY-MM-DD" strings for every day that has at least one order */
  function calBuildDataSet() {
    const s = new Set();
    for (const o of allOrders) {
      s.add(fmtYMD(o.date));
    }
    return s;
  }

  /** Render the day-grid for calState.year / calState.month */
  function calRender() {
    const { year, month } = calState;
    document.getElementById("cal-month-label").textContent = MONTH_NAMES[month];
    document.getElementById("cal-year-label").textContent  = year;

    const daysInMonth  = new Date(year, month + 1, 0).getDate();
    const firstWeekday = new Date(year, month, 1).getDay(); // 0=Sun
    const selectedVal  = document.getElementById("ref-date").value; // "YYYY-MM-DD"
    const dataSet      = calBuildDataSet();

    let html = "";
    // Empty cells before the 1st
    for (let i = 0; i < firstWeekday; i++) {
      html += `<button class="cal-day cal-day--empty" tabindex="-1" disabled></button>`;
    }
    // Day cells
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${year}-${String(month + 1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
      const hasData  = dataSet.has(key);
      const isSelected = key === selectedVal;
      let cls = "cal-day";
      if (hasData)    cls += " cal-day--has-data";
      if (isSelected) cls += " cal-day--selected";
      html += `<button class="${cls}" data-date="${key}">${d}</button>`;
    }

    document.getElementById("cal-days").innerHTML = html;

    // Click handler — delegate from parent
    document.getElementById("cal-days").onclick = function (e) {
      const btn = e.target.closest(".cal-day[data-date]");
      if (!btn) return;
      const date = btn.dataset.date;
      document.getElementById("ref-date").value = date;
      renderAll();
      calRender(); // refresh selection highlight
      calClose();
    };
  }

  function calOpen() {
    // Initialise view to the currently selected date's month
    const selDate = parseDate(document.getElementById("ref-date").value);
    const base    = selDate || calState.latestDate || new Date();
    calState.year  = base.getFullYear();
    calState.month = base.getMonth();
    calRender();
    document.getElementById("cal-popup").classList.remove("hidden");
    document.getElementById("cal-trigger").classList.add("active");
  }

  function calClose() {
    document.getElementById("cal-popup").classList.add("hidden");
    document.getElementById("cal-trigger").classList.remove("active");
  }

  function calToggle() {
    const popup = document.getElementById("cal-popup");
    popup.classList.contains("hidden") ? calOpen() : calClose();
  }

  function initCalendar() {
    // Trigger button
    document.getElementById("cal-trigger").addEventListener("click", function (e) {
      e.stopPropagation();
      calToggle();
    });

    // Prev / Next month
    document.getElementById("cal-prev").addEventListener("click", function (e) {
      e.stopPropagation();
      if (calState.month === 0) { calState.month = 11; calState.year--; }
      else calState.month--;
      calRender();
    });
    document.getElementById("cal-next").addEventListener("click", function (e) {
      e.stopPropagation();
      if (calState.month === 11) { calState.month = 0; calState.year++; }
      else calState.month++;
      calRender();
    });

    // "Latest Date" footer button
    document.getElementById("cal-goto-latest").addEventListener("click", function (e) {
      e.stopPropagation();
      if (!calState.latestDate) return;
      const ld = calState.latestDate;
      calState.year  = ld.getFullYear();
      calState.month = ld.getMonth();
      document.getElementById("ref-date").value = fmtYMD(ld);
      renderAll();
      calRender();
      calClose();
    });

    // Stop popup itself from bubbling to document
    document.getElementById("cal-popup").addEventListener("click", function (e) {
      e.stopPropagation();
    });

    // Close when clicking outside
    document.addEventListener("click", function (e) {
      if (!document.getElementById("cal-popup").classList.contains("hidden")) {
        calClose();
      }
    });

    // Close on Escape
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") calClose();
    });
  }

  // ── LOADING STATE ───────────────────────────────
  function showLoading() {
    document.getElementById("leaderboard-body").innerHTML =
      `<tr class="skeleton-row"><td colspan="8"><div class="skeleton-line"></div></td></tr>`.repeat(5);
    document.getElementById("destinations-list").innerHTML =
      `<div class="skeleton-dest"></div>`.repeat(6);
  }

  // ── INIT ────────────────────────────────────────
  async function init() {
    // Set picker to today initially (will be overridden to latest DB date after fetch)
    document.getElementById("ref-date").value = fmtYMD(new Date());

    showLoading();

    try {
      await fetchAll();
      renderAll();
    } catch (err) {
      showError("Failed to load data: " + (err.message || String(err)));
    }

    // Date picker change -> re-render (no re-fetch)
    document.getElementById("ref-date").addEventListener("change", renderAll);

    // Custom calendar widget
    initCalendar();

    // Wallet modal
    document.getElementById("btn-wallet").addEventListener("click", openModal);
    document.getElementById("modal-close").addEventListener("click", closeModal);
    document.getElementById("modal-backdrop").addEventListener("click", function (e) {
      if (e.target === this) closeModal();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeModal();
    });

    // CSV
    document.getElementById("btn-csv").addEventListener("click", function () {
      downloadCSV(_lastLeaderboardRows);
    });

    // Logout placeholder
    document.getElementById("logout-link").addEventListener("click", function (e) {
      e.preventDefault();
      console.log("[Nexsim] Logout clicked");
    });

    // Dashboard btn -> scroll top
    document.getElementById("btn-dashboard").addEventListener("click", function () {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    // Error dismiss
    document.getElementById("error-dismiss").addEventListener("click", function () {
      document.getElementById("error-banner").classList.add("hidden");
    });
  }

  // ── BOOT ────────────────────────────────────────
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

})();