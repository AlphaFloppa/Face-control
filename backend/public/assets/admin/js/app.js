/* =========================================================
   УТИЛИТЫ
   ========================================================= */
const $ = (sel) => document.querySelector(sel);

/* Экранирование для вставки в HTML/атрибуты.
   Twig экранирует серверные шаблоны сам, но админка собирает
   разметку в JS через innerHTML — там данные из API нужно
   экранировать вручную. */
function escapeHtml(value) {
    return String(value ?? "").replace(
        /[&<>"']/g,
        (ch) =>
            ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;",
            })[ch],
    );
}

const el = (tag, props = {}, html = "") => {
    const n = document.createElement(tag);
    Object.assign(n, props);
    if (html) n.innerHTML = html;
    return n;
};

function toast(msg, type = "ok") {
    const t = document.createElement("div");
    t.className = `toast ${type}`;
    // textContent, а не innerHTML: в сообщениях бывают имена пользователей.
    t.textContent = String(msg);
    $("#toast-container").appendChild(t);
    setTimeout(() => t.remove(), 2600);
}

/* Обёртка над fetch с обработкой неавторизованного доступа */
async function apiFetch(url, options = {}) {
    const resp = await fetch(url, options);
    if (resp.status === 302 || resp.status === 401 || resp.status === 403) {
        // Сессия истекла или не авторизован — перенаправляем на вход
        window.location.href = "/login";
        throw new Error("Unauthorized");
    }
    return resp;
}

/* =========================================================
   КЛАВИАТУРНАЯ НАВИГАЦИЯ
   =========================================================
   bind() вешает один обработчик на контейнер страницы и каждый раз
   заново собирает элементы по селектору, поэтому переживает
   перерисовки. Возвращает функцию отписки для ctx.onCleanup.
     ↑/↓ (←/→ при horizontal) — перемещение фокуса;
     Home/End — к первому/последнему;
     Enter/Space — действие (onActivate);
     Delete/Backspace — удалить (onDelete);
     Escape — onEscape.
   ========================================================= */
const KeyboardNav = (() => {
    function isTyping(target) {
        if (!target) return false;
        const tag = String(target.tagName || "").toLowerCase();
        return (
            tag === "input" ||
            tag === "textarea" ||
            tag === "select" ||
            target.isContentEditable
        );
    }

    function makeFocusable(container, selector) {
        container.querySelectorAll(selector).forEach((item) => {
            if (!item.hasAttribute("tabindex"))
                item.setAttribute("tabindex", "0");
        });
    }

    function bind(container, selector, options = {}) {
        const { horizontal = false, onActivate, onDelete, onEscape } = options;

        const handler = (event) => {
            if (event.defaultPrevented) return;

            if (event.key === "Escape" && onEscape) {
                onEscape(event);
                return;
            }

            const items = Array.from(container.querySelectorAll(selector));
            if (!items.length || isTyping(event.target)) return;

            let focused = document.activeElement;
            if (focused && !items.includes(focused) && focused.closest) {
                focused = focused.closest(selector);
            }
            const current = items.indexOf(focused);
            const prevKey = horizontal ? "ArrowLeft" : "ArrowUp";
            const nextKey = horizontal ? "ArrowRight" : "ArrowDown";
            let next = null;

            if (event.key === nextKey) {
                next =
                    current < 0 ? 0 : Math.min(items.length - 1, current + 1);
            } else if (event.key === prevKey) {
                next = current < 0 ? 0 : Math.max(0, current - 1);
            } else if (event.key === "Home") {
                next = 0;
            } else if (event.key === "End") {
                next = items.length - 1;
            } else if (event.key === "Enter" || event.key === " ") {
                if (current < 0) return;
                event.preventDefault();
                if (onActivate) onActivate(items[current], current);
                else items[current].click();
                return;
            } else if (
                (event.key === "Delete" || event.key === "Backspace") &&
                current >= 0 &&
                onDelete
            ) {
                event.preventDefault();
                onDelete(items[current], current);
                return;
            } else {
                return;
            }

            event.preventDefault();
            items[next].focus();
        };

        container.addEventListener("keydown", handler);
        return () => container.removeEventListener("keydown", handler);
    }

    return { bind, makeFocusable };
})();

/* =========================================================
   ЖИВЫЕ УСТРОЙСТВА — обнаружение через Mercure heartbeat
   =========================================================
   Устройства сами публикуют heartbeat в /devices/heartbeat.
   Здесь мы держим одно SSE-соединение, собираем список живых
   устройств и рассылаем события страницам (dashboard/devices).
   ========================================================= */
const LiveDevices = (() => {
    const HEARTBEAT_TIMEOUT = 15000; // 3 пропущенных heartbeat по 5 с

    const devices = new Map();
    const changeSubs = new Set();
    const pingSubs = new Set();
    const statusSubs = new Set();
    const pending = new Map();
    const timeouts = new Set();

    let es = null;
    let refs = 0;
    let reconnectTimer = null;
    let sweepTimer = null;
    let status = "idle";

    function snapshot() {
        return Array.from(devices.values()).sort((a, b) =>
            a.id.localeCompare(b.id),
        );
    }

    function setStatus(next) {
        if (status === next) return;
        status = next;
        for (const fn of statusSubs) {
            try {
                fn(next);
            } catch (e) {
                console.error(e);
            }
        }
    }

    function notifyChange() {
        const list = snapshot();
        for (const fn of changeSubs) {
            try {
                fn(list);
            } catch (e) {
                console.error(e);
            }
        }
    }

    function emitPing(event) {
        for (const fn of pingSubs) {
            try {
                fn(event);
            } catch (e) {
                console.error(e);
            }
        }
    }

    function touch(payload) {
        const id = payload && payload.deviceId;
        if (!id) return;

        const prev = devices.get(id);
        if (prev) {
            prev.lastSeen = Date.now();
            let changed = false;
            if (payload.name && payload.name !== prev.name) {
                prev.name = payload.name;
                changed = true;
            }
            if (payload.host && payload.host !== prev.host) {
                prev.host = payload.host;
                changed = true;
            }
            if (changed) notifyChange();
            return;
        }

        devices.set(id, {
            id,
            name: payload.name || id,
            host: payload.host || "",
            lastSeen: Date.now(),
        });
        notifyChange();
    }

    function sweep() {
        const now = Date.now();
        let changed = false;
        for (const [id, d] of devices) {
            if (now - d.lastSeen > HEARTBEAT_TIMEOUT) {
                devices.delete(id);
                changed = true;
            }
        }
        if (changed) notifyChange();
    }

    function handlePong(payload) {
        const rec = pending.get(payload.requestId);
        if (rec) {
            pending.delete(payload.requestId);
            emitPing({
                deviceId: rec.deviceId,
                status: "ok",
                latency: Date.now() - rec.sentAt,
            });
        }
        touch(payload);
    }

    function scheduleReconnect() {
        if (reconnectTimer || !refs) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (refs) connect();
        }, 5000);
    }

    async function connect() {
        if (typeof EventSource === "undefined") {
            setStatus("unsupported");
            return;
        }
        setStatus("connecting");

        try {
            const resp = await apiFetch("/api/devices/mercure");
            if (!resp.ok) throw new Error("HTTP " + resp.status);
            const cfg = await resp.json();
            if (!refs) return;

            const topics = [
                "topic=" + encodeURIComponent("/devices/heartbeat"),
                "topic=" + encodeURIComponent("/devices/{id}/telemetry"),
            ].join("&");

            const source = new EventSource(
                `${cfg.hub}?${topics}&authorization=${encodeURIComponent(cfg.token)}`,
            );
            es = source;

            source.onopen = () => {
                if (es === source) setStatus("connected");
            };
            source.onerror = () => {
                if (es !== source) return;
                setStatus("reconnecting");
                source.close();
                es = null;
                scheduleReconnect();
            };
            source.onmessage = (e) => {
                if (es !== source) return;
                let payload;
                try {
                    payload = JSON.parse(e.data);
                } catch (err) {
                    return;
                }
                if (payload.type === "heartbeat") touch(payload);
                else if (payload.type === "pong") handlePong(payload);
            };
        } catch (e) {
            setStatus("error");
            scheduleReconnect();
        }
    }

    function acquire() {
        refs++;
        if (refs > 1) return;

        sweep();
        if (sweepTimer) clearInterval(sweepTimer);
        sweepTimer = setInterval(sweep, 5000);
        connect();
    }

    function release() {
        refs = Math.max(0, refs - 1);
        if (refs > 0) return;

        if (es) {
            es.close();
            es = null;
        }
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        if (sweepTimer) {
            clearInterval(sweepTimer);
            sweepTimer = null;
        }
        for (const t of timeouts) clearTimeout(t);
        timeouts.clear();
        pending.clear();
        setStatus("idle");
    }

    function ping(id) {
        emitPing({ deviceId: id, status: "sending" });
        apiFetch(`/api/devices/${encodeURIComponent(id)}/ping`, {
            method: "POST",
        })
            .then((r) =>
                r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status)),
            )
            .then((data) => {
                pending.set(data.requestId, {
                    deviceId: id,
                    sentAt: Date.now(),
                });
                const t = setTimeout(() => {
                    timeouts.delete(t);
                    if (!pending.has(data.requestId)) return;
                    pending.delete(data.requestId);
                    emitPing({ deviceId: id, status: "timeout" });
                }, 5000);
                timeouts.add(t);
            })
            .catch(() => emitPing({ deviceId: id, status: "error" }));
    }

    return {
        acquire,
        release,
        ping,
        list: snapshot,
        onChange(fn) {
            changeSubs.add(fn);
            fn(snapshot());
            return () => changeSubs.delete(fn);
        },
        onPing(fn) {
            pingSubs.add(fn);
            return () => pingSubs.delete(fn);
        },
        onStatus(fn) {
            statusSubs.add(fn);
            fn(status);
            return () => statusSubs.delete(fn);
        },
    };
})();

/* =========================================================
   МОДАЛЬНОЕ ОКНО
   ========================================================= */
let modalCallback = null;

function openModal(title, bodyHTML, footerHTML, onSave) {
    $("#modal-title").textContent = title;
    $("#modal-body").innerHTML = bodyHTML;
    $("#modal-footer").innerHTML = footerHTML;
    $("#modal").hidden = false;
    modalCallback = onSave;
}
function closeModal() {
    $("#modal").hidden = true;
    modalCallback = null;
}

document.addEventListener("click", (e) => {
    if (e.target.classList.contains("modal-overlay")) closeModal();
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
});

/* =========================================================
   ЧАСЫ
   ========================================================= */
function startClock() {
    const pad = (n) => String(n).padStart(2, "0");
    const tick = () => {
        const now = new Date();
        const elDate = $("#current-date");
        if (elDate)
            elDate.textContent =
                `📅 ${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()} ` +
                `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    };
    tick();
    setInterval(tick, 30000);
}

/* =========================================================
   DASHBOARD (главная панель) — БЕЗ управления студентами!
   ========================================================= */
Router.register(
    "dashboard",
    "Административная панель",
    "Разработка системы контроля доступа с распознаванием лиц<br>на базе Edge-устройства и серверной платформы",
    async (container, ctx) => {
        /* Список устройств строится по heartbeat из Mercure */
        LiveDevices.acquire();
        ctx.onCleanup(() => LiveDevices.release());

        let allLogs = [];
        let allUsers = [];
        let chartPeriod = "7days";
        let chartInstance = null;
        let pollTimer = null;
        let isRendering = false;

        /* Загружаем логи и пользователей из API для статистики */
        async function loadData() {
            try {
                const [logsResp, usersResp] = await Promise.all([
                    apiFetch("/api/admin/logs"),
                    apiFetch("/api/users"),
                ]);
                if (logsResp.ok) {
                    allLogs = await logsResp.json();
                }
                if (usersResp.ok) {
                    allUsers = await usersResp.json();
                }
            } catch (e) {
                // silently fail
            }
        }

        function formatTime(createdAt) {
            if (!createdAt) return "—";
            const d = new Date(String(createdAt).replace(" ", "T"));
            if (isNaN(d.getTime())) return "—";
            const pad = (n) => String(n).padStart(2, "0");
            return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        }

        /* --- Статистика для графика --- */
        function groupLogsByDay(logs, period) {
            const now = new Date();
            const today = new Date(
                now.getFullYear(),
                now.getMonth(),
                now.getDate(),
            );
            let startDate = null;
            if (period === "24h") {
                startDate = new Date(today);
                startDate.setDate(today.getDate() - 1);
            } else if (period === "7days") {
                startDate = new Date(today);
                startDate.setDate(today.getDate() - 7);
            }

            const dayMap = new Map();
            for (const l of logs) {
                const d = new Date(String(l.created_at).replace(" ", "T"));
                if (isNaN(d.getTime())) continue;
                if (startDate && d < startDate) continue;
                const dayKey = d.toISOString().split("T")[0]; // YYYY-MM-DD
                if (!dayMap.has(dayKey)) {
                    dayMap.set(dayKey, { pass: 0, denied: 0 });
                }
                const stats = dayMap.get(dayKey);
                if (l.status === "pass") stats.pass++;
                else if (l.status === "denied") stats.denied++;
            }

            const labels = [];
            const successData = [];
            const deniedData = [];
            const sortedDays = Array.from(dayMap.keys()).sort();
            for (const dayKey of sortedDays) {
                const stats = dayMap.get(dayKey);
                const d = new Date(dayKey + "T00:00:00");
                labels.push(
                    d.toLocaleDateString("ru-RU", {
                        day: "numeric",
                        month: "short",
                    }),
                );
                successData.push(stats.pass);
                deniedData.push(stats.denied);
            }

            return { labels, successData, deniedData };
        }

        function renderChart() {
            const canvas = $("#accessChart");
            if (!canvas) return; // страница уже сменилась
            if (typeof Chart === "undefined") return; // Chart.js не загрузился
            const ctx = canvas.getContext("2d");
            const { labels, successData, deniedData } = groupLogsByDay(
                allLogs,
                chartPeriod,
            );
            const maxVal = Math.max(...successData, ...deniedData, 1);
            const maxY = Math.ceil(maxVal / 5) * 5;

            if (chartInstance) {
                chartInstance.destroy();
            }

            chartInstance = new Chart(ctx, {
                type: "line",
                data: {
                    labels: labels,
                    datasets: [
                        {
                            label: "Успешные проходы",
                            data: successData,
                            borderColor: "#2563eb",
                            backgroundColor: "rgba(37,99,235,.08)",
                            tension: 0.35,
                            fill: true,
                            pointRadius: 4,
                            pointBackgroundColor: "#2563eb",
                        },
                        {
                            label: "Попытки отказа",
                            data: deniedData,
                            borderColor: "#ef4444",
                            backgroundColor: "rgba(239,68,68,.06)",
                            tension: 0.35,
                            fill: true,
                            pointRadius: 4,
                            pointBackgroundColor: "#ef4444",
                        },
                    ],
                },
                options: {
                    responsive: true,
                    plugins: { legend: { position: "bottom" } },
                    scales: {
                        y: {
                            beginAtZero: true,
                            max: maxY,
                            ticks: { stepSize: 1 },
                        },
                        x: { grid: { display: false } },
                    },
                },
            });
        }

        async function render() {
            if (!ctx.isCurrent() || isRendering) return;
            isRendering = true;
            try {
                await loadData();
                /* Пока ждали ответ API, пользователь мог уйти со страницы */
                if (!ctx.isCurrent()) return;

                // Только успешные проходы (pass) для таблицы "последние проходы"
                const recentPasses = allLogs
                    .filter((l) => l.status === "pass")
                    .slice(0, 10);
                const liveDevices = LiveDevices.list();

                const html = `
        <section class="stats">
            <div class="card stat blue">
                <div class="icon">👥</div>
                <h3>${allUsers.length}</h3>
                <p>Всего студентов</p>
            </div>
            <div class="card stat green">
                <div class="icon">✅</div>
                <h3>${allLogs.filter((l) => l.status === "pass").length}</h3>
                <p>Успешных проходов</p>
            </div>
            <div class="card stat orange">
                <div class="icon">📝</div>
                <h3>${allUsers.filter((u) => u.confirmed === false || u.confirmed === 0 || u.confirmed === null).length}</h3>
                <p>Заявки на регистрацию<br><a href="#requests">→ Подробнее</a></p>
            </div>
            <div class="card stat red">
                <div class="icon">🚫</div>
                <h3>${allLogs.filter((l) => l.status === "denied").length}</h3>
                <p>Отказов в доступе</p>
            </div>
        </section>

        <section class="row">
            <div class="card chart-card">
                <div class="card-header">
                    <h3>📊 Статистика доступа</h3>
                    <select id="chart-period-select">
                        <option value="24h">За 24 часа</option>
                        <option value="7days" selected>За 7 дней</option>
                        <option value="all">За все время</option>
                    </select>
                </div>
                <canvas id="accessChart" height="220"></canvas>
            </div>
            <div class="card">
                <div class="card-header">
                    <h3>🕐 Последние проходы</h3>
                    <a href="#log">Все записи →</a>
                </div>
                <table class="small-table">
                    <thead><tr><th>Студент</th><th>Помещение</th><th>Время</th></tr></thead>
                    <tbody>
                    ${recentPasses
                        .map((l) => {
                            const student =
                                l.name && l.surname
                                    ? l.surname + " " + l.name
                                    : l.userid || "—";
                            const room = l.roomid ? l.roomid.slice(0, 8) : "—";
                            return `
                        <tr>
                            <td>${escapeHtml(student)}</td>
                            <td>${escapeHtml(room)}</td>
                            <td>${escapeHtml(formatTime(l.created_at))}</td>
                        </tr>`;
                        })
                        .join("")}
                    </tbody>
                </table>
            </div>
        </section>

        <section class="row">
            <div class="card">
                <div class="card-header">
                    <h3>💻 Управление устройствами</h3>
                    <span class="status ${liveDevices.length ? "ok" : "off"}">${liveDevices.length ? "● " + liveDevices.length + " в сети" : "● Нет устройств"}</span>
                </div>
                <div class="devices">
                ${
                    liveDevices.length
                        ? liveDevices
                              .map(
                                  (d) => `
                    <div class="device">
                        <div class="camera-thumb">📷</div>
                        <div style="white-space: nowrap; display: flex; flex-flow: column nowrap;">
                            <b>${escapeHtml(d.name)}</b>
                            <small>${escapeHtml(d.host || d.id)}</small>
                        </div>
                        <a class="btn-secondary" href="#devices">Управление →</a>
                    </div>
                `,
                              )
                              .join("")
                        : '<p style="color:#6b7280;padding:12px 0">Нет подключённых устройств</p>'
                }
                </div>
            </div>
        </section>
        `;
                if (!ctx.isCurrent()) return;

                container.innerHTML = html;

                // Инициализация графика
                renderChart();

                // Обработчик смены периода
                const sel = $("#chart-period-select");
                if (sel) {
                    sel.value = chartPeriod;
                    sel.onchange = (e) => {
                        chartPeriod = e.target.value;
                        renderChart();
                    };
                }
            } finally {
                isRendering = false;
            }
        }

        function startPolling() {
            render();
            if (pollTimer) clearInterval(pollTimer);
            pollTimer = setInterval(render, 5000);
        }

        function stopPolling() {
            if (pollTimer) {
                clearInterval(pollTimer);
                pollTimer = null;
            }
            if (chartInstance) {
                chartInstance.destroy();
                chartInstance = null;
            }
        }

        /* Остановить polling при уходе со страницы (роутер сам вызовет) */
        ctx.onCleanup(stopPolling);

        startPolling();
    },
);

/* =========================================================
   СТРАНИЦА: УПРАВЛЕНИЕ СТУДЕНТАМИ (CRUD)
   ========================================================= */
Router.register(
    "students",
    "Управление студентами",
    "Список студентов из системы контроля доступа",
    async (container, ctx) => {
        container.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>👥 Список студентов</h3>
                </div>
                <input type="text" class="search" id="student-search" placeholder="🔍 Поиск по ФИО...">
                <p class="kbd-hint">↑/↓ — выбор студента · Enter — перейти к удалению · Delete — удалить · Esc — очистить поиск</p>
                <table>
                    <thead>
                        <tr><th>ФИО</th><th style="text-align:right">Действия</th></tr>
                    </thead>
                    <tbody id="students-tbody"></tbody>
                </table>
                <div class="pagination">Всего: <span id="students-count"></span></div>
            </div>
        `;

        let students = [];

        async function load() {
            try {
                const resp = await apiFetch("/api/users");
                if (!resp.ok) throw new Error("Ошибка загрузки");
                students = await resp.json();
            } catch (e) {
                toast("Не удалось загрузить список студентов", "err");
                students = [];
            }
            /* Пока ждали ответ API, пользователь мог уйти со страницы */
            if (!ctx.isCurrent()) return;
            render();
        }

        const render = (filter = "") => {
            const tbody = $("#students-tbody");
            if (!ctx.isCurrent() || !tbody) return;
            const q = filter.toLowerCase();
            const list = students.filter((s) =>
                (s.name + " " + (s.surname || "")).toLowerCase().includes(q),
            );
            tbody.innerHTML = list
                .map(
                    (s) => `
                <tr>
                    <td>${escapeHtml(s.name)} ${escapeHtml(s.surname || "")}</td>
                    <td style="text-align:right;white-space:nowrap">
                        <button class="btn-icon btn-danger" title="Удалить" data-id="${escapeHtml(s.id)}">🗑</button>
                    </td>
                </tr>
            `,
                )
                .join("");
            $("#students-count").textContent = list.length;

            // Подвязываем обработчики на кнопки удаления
            document
                .querySelectorAll("#students-tbody .btn-danger")
                .forEach((btn) => {
                    btn.addEventListener("click", (e) => {
                        const id = e.currentTarget.getAttribute("data-id");
                        deleteStudent(id);
                    });
                });

            KeyboardNav.makeFocusable(tbody, "tr");
        };

        async function deleteStudent(id) {
            const s = students.find((x) => x.id === id);
            if (!s) return;
            if (!confirm("Удалить студента " + s.name + " " + s.surname + "?"))
                return;
            try {
                const resp = await apiFetch(
                    "/api/users/" + encodeURIComponent(id),
                    { method: "DELETE" },
                );
                if (!resp.ok) throw new Error("Ошибка удаления");
                students = students.filter((x) => x.id !== id);
                toast("Студент удалён");
                render();
            } catch (e) {
                toast("Не удалось удалить студента", "err");
            }
        }

        $("#student-search").addEventListener("input", (e) =>
            render(e.target.value),
        );

        const unbind = KeyboardNav.bind(container, "#students-tbody tr", {
            onActivate: (row) => {
                const btn = row.querySelector(".btn-danger");
                if (btn) btn.focus();
            },
            onDelete: (row) => {
                const btn = row.querySelector(".btn-danger");
                if (btn) btn.click();
            },
            onEscape: () => {
                const search = $("#student-search");
                if (!search) return;
                if (search.value) {
                    search.value = "";
                    render("");
                }
                search.focus();
            },
        });
        ctx.onCleanup(unbind);

        load();
    },
);
/* =========================================================
   СТРАНИЦА: РАЗРЕШЕНИЯ И ОГРАНИЧЕНИЯ
   =========================================================
   Данные полностью реальные:
     GET /api/users        — студенты
     GET /api/locations    — локации
     GET /api/permissions  — уже выданные разрешения
     PUT /api/users/{id}/permissions — сохранить набор локаций
   Диалог — нативный <dialog> (стандартный HTML-элемент).
   ========================================================= */
Router.register(
    "permissions",
    "Разрешения и ограничения",
    "Настройте права доступа студентов к помещениям университета",
    async (container, ctx) => {
        container.innerHTML = `
            <div class="card">
                <div class="card-header"><h3>✅ Права доступа студентов</h3></div>
                <p style="color:#6b7280;padding:12px 0">Загрузка…</p>
            </div>`;

        const esc = (value) =>
            String(value ?? "").replace(
                /[&<>"']/g,
                (ch) =>
                    ({
                        "&": "&amp;",
                        "<": "&lt;",
                        ">": "&gt;",
                        '"': "&quot;",
                        "'": "&#39;",
                    })[ch],
            );

        let users, locations, permissions;
        try {
            const [usersResp, locationsResp, permissionsResp] =
                await Promise.all([
                    apiFetch("/api/users"),
                    apiFetch("/api/locations"),
                    apiFetch("/api/permissions"),
                ]);
            if (!usersResp.ok || !locationsResp.ok || !permissionsResp.ok) {
                throw new Error("HTTP error");
            }
            [users, locations, permissions] = await Promise.all([
                usersResp.json(),
                locationsResp.json(),
                permissionsResp.json(),
            ]);
        } catch (e) {
            if (ctx.isCurrent()) {
                container.innerHTML = `
                    <div class="card">
                        <div class="card-header"><h3>✅ Права доступа студентов</h3></div>
                        <p style="color:#dc2626;padding:12px 0">Не удалось загрузить данные</p>
                    </div>`;
            }
            return;
        }
        if (!ctx.isCurrent()) return;

        const locationName = (id) => {
            const found = locations.find((l) => l.id === id);
            return found ? found.name : id;
        };

        const permsFor = (userId) =>
            permissions
                .filter((p) => p.userid === userId)
                .map((p) => ({ id: p.locationid, name: p.location }))
                .sort((a, b) => a.name.localeCompare(b.name, "ru"));

        /* Закрываем открытые диалоги при уходе со страницы */
        const closeDialogs = () => {
            document.querySelectorAll("dialog.perm-dialog").forEach((dlg) => {
                if (dlg.open) dlg.close();
                dlg.remove();
            });
        };
        ctx.onCleanup(closeDialogs);

        function renderTable() {
            container.innerHTML = `
                <div class="card">
                    <div class="card-header">
                        <h3>✅ Права доступа студентов</h3>
                        <span class="status info">● ${users.length} студентов</span>
                    </div>
                    <p class="kbd-hint">↑/↓ — выбор студента · Enter — настроить доступ</p>
                    <table>
                        <thead>
                            <tr>
                                <th>Студент</th>
                                <th>Разрешённые помещения</th>
                                <th style="text-align:right">Действия</th>
                            </tr>
                        </thead>
                        <tbody id="permissions-tbody">
                        ${
                            users.length
                                ? users
                                      .map((user) => {
                                          const granted = permsFor(user.id);
                                          const fullName =
                                              `${esc(user.surname || "")} ${esc(user.name || "")}`.trim();
                                          return `
                            <tr>
                                <td>${fullName || "Без имени"}</td>
                                <td>${
                                    granted.length
                                        ? granted
                                              .map(
                                                  (room) =>
                                                      `<span class="status ok">${esc(room.name)}</span>`,
                                              )
                                              .join(" ")
                                        : '<span style="color:#9ca3af">—</span>'
                                }</td>
                                <td style="text-align:right">
                                    <button class="btn-secondary" data-configure="${esc(user.id)}">Настроить</button>
                                </td>
                            </tr>`;
                                      })
                                      .join("")
                                : `
                            <tr><td colspan="3" style="color:#6b7280;padding:12px 0">Нет студентов</td></tr>`
                        }
                        </tbody>
                    </table>
                </div>`;

            container.querySelectorAll("[data-configure]").forEach((btn) => {
                btn.addEventListener("click", () => {
                    const user = users.find(
                        (u) => u.id === btn.dataset.configure,
                    );
                    if (user) openDialog(user, btn);
                });
            });

            KeyboardNav.makeFocusable(container, "#permissions-tbody tr");
        }

        function openDialog(user, trigger) {
            const grantedIds = new Set(permsFor(user.id).map((r) => r.id));
            const fullName =
                `${user.surname || ""} ${user.name || ""}`.trim() ||
                "Без имени";

            const dlg = document.createElement("dialog");
            dlg.className = "perm-dialog";
            dlg.innerHTML = `
                <div class="perm-dialog-head">
                    <div>
                        <h3>Доступ: ${esc(fullName)}</h3>
                        <p>Отметьте помещения, куда студенту разрешён вход</p>
                    </div>
                    <button type="button" class="modal-close" data-close aria-label="Закрыть">✕</button>
                </div>
                <div class="perm-dialog-body">
                    <p class="kbd-hint">↑/↓ — выбор помещения · Space — отметить · Enter — применить · Esc — закрыть</p>
                    ${
                        locations.length
                            ? locations
                                  .map(
                                      (location) => `
                        <label class="perm-option">
                            <input type="checkbox" value="${esc(location.id)}" ${grantedIds.has(location.id) ? "checked" : ""}>
                            <span>${esc(location.name)}</span>
                        </label>`,
                                  )
                                  .join("")
                            : `
                        <p style="color:#6b7280">Локации не найдены</p>`
                    }
                </div>
                <div class="perm-dialog-foot">
                    <button type="button" class="btn-secondary" data-close>Отмена</button>
                    <button type="button" class="btn-primary" data-apply>Применить изменения</button>
                </div>`;

            document.body.appendChild(dlg);
            dlg.showModal();

            dlg.addEventListener("close", () => {
                dlg.remove();
                if (trigger && trigger.isConnected) trigger.focus();
            });
            dlg.querySelectorAll("[data-close]").forEach((btn) => {
                btn.addEventListener("click", () => dlg.close());
            });

            const applyBtn = dlg.querySelector("[data-apply]");
            applyBtn.addEventListener("click", async () => {
                const selected = Array.from(
                    dlg.querySelectorAll('input[type="checkbox"]:checked'),
                ).map((input) => input.value);

                applyBtn.disabled = true;
                applyBtn.textContent = "Сохранение…";

                try {
                    const resp = await apiFetch(
                        `/api/users/${encodeURIComponent(user.id)}/permissions`,
                        {
                            method: "PUT",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ locations: selected }),
                        },
                    );
                    if (!resp.ok) throw new Error("HTTP " + resp.status);

                    const data = await resp.json();
                    const saved = Array.isArray(data.locations)
                        ? data.locations
                        : selected;

                    permissions = permissions.filter(
                        (p) => p.userid !== user.id,
                    );
                    for (const locationId of saved) {
                        permissions.push({
                            userid: user.id,
                            locationid: locationId,
                            location: locationName(locationId),
                        });
                    }

                    dlg.close();
                    if (!ctx.isCurrent()) return;
                    toast("Права обновлены");
                    renderTable();
                } catch (e) {
                    applyBtn.disabled = false;
                    applyBtn.textContent = "Применить изменения";
                    toast("Не удалось сохранить права", "err");
                }
            });

            // Клавиатура внутри диалога: ↑/↓ между помещениями, Enter — применить.
            const options = Array.from(
                dlg.querySelectorAll(".perm-option input"),
            );
            dlg.addEventListener("keydown", (event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    if (!options.length) return;
                    event.preventDefault();
                    const current = options.indexOf(document.activeElement);
                    const delta = event.key === "ArrowDown" ? 1 : -1;
                    const next =
                        current < 0
                            ? 0
                            : (current + delta + options.length) %
                              options.length;
                    options[next].focus();
                } else if (event.key === "Enter") {
                    const tag = String(
                        (document.activeElement &&
                            document.activeElement.tagName) ||
                            "",
                    ).toLowerCase();
                    if (tag === "button") return; // нативному клику не мешаем
                    event.preventDefault();
                    applyBtn.click();
                }
            });
            if (options[0]) options[0].focus();
        }

        renderTable();

        const unbind = KeyboardNav.bind(container, "#permissions-tbody tr", {
            onActivate: (row) => {
                const btn = row.querySelector("[data-configure]");
                if (btn) btn.click();
            },
        });
        ctx.onCleanup(unbind);
    },
);

/* =========================================================
   СТРАНИЦА: ДОБАВЛЕНИЕ ЛОКАЦИЙ
   =========================================================
   Список помещений, инлайн-создание и переименование.
   Данные: GET/POST /api/locations, PATCH/DELETE /api/locations/{id}.
   Создание локации не выдаёт никому разрешений — это нормально.
   ========================================================= */
Router.register(
    "locations",
    "Добавление локаций",
    "Список помещений университета и управление ими",
    async (container, ctx) => {
        container.innerHTML = `
            <div class="card">
                <div class="card-header"><h3>📍 Локации</h3></div>
                <p style="color:#6b7280;padding:12px 0">Загрузка…</p>
            </div>`;

        const esc = (value) =>
            String(value ?? "").replace(
                /[&<>"']/g,
                (ch) =>
                    ({
                        "&": "&amp;",
                        "<": "&lt;",
                        ">": "&gt;",
                        '"': "&quot;",
                        "'": "&#39;",
                    })[ch],
            );

        let locations;
        try {
            const resp = await apiFetch("/api/locations");
            if (!resp.ok) throw new Error("HTTP " + resp.status);
            const data = await resp.json();
            locations = Array.isArray(data) ? data : [];
        } catch (e) {
            if (ctx.isCurrent()) {
                container.innerHTML = `
                    <div class="card">
                        <div class="card-header"><h3>📍 Локации</h3></div>
                        <p style="color:#dc2626;padding:12px 0">Не удалось загрузить локации</p>
                    </div>`;
            }
            return;
        }
        if (!ctx.isCurrent()) return;

        let draft = null;

        const sortLocations = () =>
            locations.sort((a, b) =>
                String(a.name || "").localeCompare(String(b.name || ""), "ru"),
            );

        function render() {
            sortLocations();
            const activeRow =
                document.activeElement && document.activeElement.closest
                    ? document.activeElement.closest(".loc-row")
                    : null;
            const focusedId =
                activeRow && activeRow.dataset.id ? activeRow.dataset.id : null;
            container.innerHTML = `
                <div class="card">
                    <div class="card-header">
                        <h3>📍 Локации</h3>
                        <span class="status info">● ${locations.length} помещений</span>
                    </div>
                    <button type="button" class="btn-primary loc-add" data-add>➕ Добавить новую локацию</button>
                    <p class="kbd-hint">↑/↓ — выбор локации · Enter — переименовать · Delete — удалить · Esc — отменить редактирование</p>
                    <div class="loc-list" data-list></div>
                </div>`;

            const list = container.querySelector("[data-list]");
            if (draft) list.appendChild(draftRow());
            locations.forEach((loc) => list.appendChild(locationRow(loc)));
            container
                .querySelector("[data-add]")
                .addEventListener("click", addDraft);
            KeyboardNav.makeFocusable(list, ".loc-row:not(.draft)");
            if (focusedId) {
                const row = Array.from(list.querySelectorAll(".loc-row")).find(
                    (item) => item.dataset.id === focusedId,
                );
                if (row) row.focus();
            }
        }

        function addDraft() {
            if (draft) {
                const input = container.querySelector(
                    ".loc-row.draft .loc-input",
                );
                if (input) input.focus();
                return;
            }
            draft = { name: "" };
            render();
            const input = container.querySelector(".loc-row.draft .loc-input");
            if (input) input.focus();
        }

        function draftRow() {
            const row = document.createElement("div");
            row.className = "loc-row draft";
            row.innerHTML = `
                <input class="loc-input" type="text" placeholder="Название локации" maxlength="200">
                <div class="loc-actions">
                    <button type="button" class="loc-btn loc-cancel" title="Отменить">✕</button>
                    <button type="button" class="loc-btn loc-save" title="Создать">✓</button>
                </div>`;

            const input = row.querySelector(".loc-input");
            input.value = draft.name;
            input.addEventListener("input", () => {
                draft.name = input.value;
            });
            input.addEventListener("keydown", (event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    row.querySelector(".loc-save").click();
                }
                if (event.key === "Escape") {
                    draft = null;
                    render();
                }
            });

            row.querySelector(".loc-cancel").addEventListener("click", () => {
                draft = null;
                render();
            });

            const save = row.querySelector(".loc-save");
            save.addEventListener("click", async () => {
                const name = input.value.trim();
                if (!name) {
                    toast("Введите название локации", "err");
                    input.focus();
                    return;
                }
                save.disabled = true;
                try {
                    const resp = await apiFetch("/api/locations", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ name }),
                    });
                    if (!resp.ok) throw new Error("HTTP " + resp.status);
                    const created = await resp.json();
                    locations.push({ id: created.id, name: created.name });
                    draft = null;
                    if (!ctx.isCurrent()) return;
                    toast("Локация добавлена");
                    render();
                } catch (e) {
                    save.disabled = false;
                    toast("Не удалось добавить локацию", "err");
                }
            });

            return row;
        }

        function locationRow(loc) {
            const row = document.createElement("div");
            row.className = "loc-row";
            row.tabIndex = 0;
            row.dataset.id = loc.id;
            row.innerHTML = `
                <span class="loc-name" title="Нажмите, чтобы переименовать">${esc(loc.name || "Без названия")}</span>
                <input class="loc-input" type="text" maxlength="200" hidden>
                <div class="loc-actions">
                    <button type="button" class="loc-btn loc-cancel" title="Удалить локацию">✕</button>
                </div>`;

            const nameEl = row.querySelector(".loc-name");
            const input = row.querySelector(".loc-input");
            const actions = row.querySelector(".loc-actions");
            const remove = row.querySelector(".loc-cancel");

            let save = null;

            const exitEdit = () => {
                input.hidden = true;
                nameEl.hidden = false;
                if (save) {
                    save.remove();
                    save = null;
                }
                row.focus();
            };

            const saveName = async () => {
                const name = input.value.trim();
                if (!name) {
                    input.focus();
                    return;
                }

                // Название не изменилось — не дёргаем бэкенд.
                if (name === (loc.name || "")) {
                    exitEdit();
                    return;
                }

                if (save) save.disabled = true;
                try {
                    const resp = await apiFetch(
                        `/api/locations/${encodeURIComponent(loc.id)}`,
                        {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ name }),
                        },
                    );
                    if (!resp.ok) throw new Error("HTTP " + resp.status);
                    const updated = await resp.json();
                    loc.name = updated.name;
                    if (!ctx.isCurrent()) return;
                    toast("Название обновлено");
                    render();
                } catch (e) {
                    if (save) save.disabled = false;
                    toast("Не удалось сохранить название", "err");
                }
            };

            const enterEdit = () => {
                if (save) return;
                input.value = loc.name || "";
                nameEl.hidden = true;
                input.hidden = false;

                // Галочка существует только в режиме редактирования.
                save = document.createElement("button");
                save.type = "button";
                save.className = "loc-btn loc-save";
                save.title = "Сохранить название";
                save.textContent = "✓";
                save.disabled = input.value.trim() === "";
                save.addEventListener("click", saveName);
                actions.appendChild(save);

                input.focus();
                input.select();
            };

            nameEl.addEventListener("click", enterEdit);
            input.addEventListener("keydown", (event) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    exitEdit();
                }
                if (event.key === "Enter") {
                    event.preventDefault();
                    saveName();
                }
            });
            input.addEventListener("input", () => {
                if (save) save.disabled = input.value.trim() === "";
            });

            remove.addEventListener("click", async () => {
                if (
                    !window.confirm(
                        `Удалить локацию «${loc.name || "Без названия"}»?`,
                    )
                )
                    return;
                remove.disabled = true;
                try {
                    const resp = await apiFetch(
                        `/api/locations/${encodeURIComponent(loc.id)}`,
                        {
                            method: "DELETE",
                        },
                    );
                    if (!resp.ok) throw new Error("HTTP " + resp.status);
                    locations = locations.filter((item) => item.id !== loc.id);
                    if (!ctx.isCurrent()) return;
                    toast("Локация удалена");
                    render();
                } catch (e) {
                    remove.disabled = false;
                    toast("Не удалось удалить локацию", "err");
                }
            });

            return row;
        }

        render();

        const unbind = KeyboardNav.bind(container, ".loc-row:not(.draft)", {
            onActivate: (row) => {
                const name = row.querySelector(".loc-name");
                if (name && !name.hidden) name.click();
            },
            onDelete: (row) => {
                const remove = row.querySelector(".loc-cancel");
                if (remove) remove.click();
            },
        });
        ctx.onCleanup(unbind);
    },
);

/* =========================================================
   СТРАНИЦА: ЗАЯВКИ НА РЕГИСТРАЦИЮ (ожидающие подтверждения)
   ========================================================= */
Router.register(
    "requests",
    "Заявки на регистрацию",
    "Одобряйте или отклоняйте заявки на регистрацию студентов",
    async (container, ctx) => {
        container.innerHTML = `<div class="card">
            <div class="card-header"><h3>📝 Заявки на подтверждение</h3></div>
            <p class="kbd-hint">↑/↓ — выбор заявки · Enter — одобрить · Delete — отклонить</p>
            <div id="requests-list"></div>
        </div>`;
        await renderRequests();

        const unbind = KeyboardNav.bind(container, ".request-item", {
            onActivate: (item) => {
                const btn = item.querySelector(".btn-ok");
                if (btn) btn.click();
            },
            onDelete: (item) => {
                const btn = item.querySelector(".btn-no");
                if (btn) btn.click();
            },
        });
        ctx.onCleanup(unbind);
    },
);

async function renderRequests() {
    const list = $("#requests-list");
    if (!list) return;
    try {
        const resp = await apiFetch("/api/users");
        if (!resp.ok) throw new Error("Ошибка загрузки");
        const users = await resp.json();
        // Неподтверждённые пользователи (ожидают одобрения администратором)
        const pending = users.filter(
            (u) =>
                u.confirmed === false ||
                u.confirmed === 0 ||
                u.confirmed === null,
        );

        if (!pending.length) {
            list.innerHTML = `<p style="color:#6b7280;padding:12px 0">Нет заявок на подтверждение</p>`;
            updateBadges(0);
            return;
        }

        list.innerHTML = pending
            .map((u) => {
                const displayName = `${u.name || ""} ${u.surname || ""}`.trim();
                const initial = (displayName.charAt(0) || "?").toUpperCase();
                return `
                <div class="request-item" tabindex="0">
                    <div class="req-avatar" aria-hidden="true">${escapeHtml(initial)}</div>
                    <div class="req-info">
                        <b>${escapeHtml(displayName)}</b><br>
                        <small>ID: ${escapeHtml(String(u.id || "").slice(0, 8))}...</small>
                    </div>
                    <div class="req-actions">
                        <button class="btn-ok" data-user-id="${escapeHtml(u.id)}" data-user-name="${escapeHtml(displayName)}">Одобрить</button>
                        <button class="btn-no" data-user-id="${escapeHtml(u.id)}" data-user-name="${escapeHtml(displayName)}">Отклонить</button>
                    </div>
                </div>
            `;
            })
            .join("");

        // Без inline onclick: имя пользователя не попадает в JS-код/HTML-атрибут.
        list.querySelectorAll(".btn-ok").forEach((btn) => {
            btn.addEventListener("click", () =>
                confirmUser(btn.dataset.userId, btn.dataset.userName),
            );
        });
        list.querySelectorAll(".btn-no").forEach((btn) => {
            btn.addEventListener("click", () =>
                rejectUser(btn.dataset.userId, btn.dataset.userName),
            );
        });

        updateBadges(pending.length);
    } catch (e) {
        list.innerHTML = `<p style="color:#dc2626;padding:12px 0">Ошибка загрузки заявок</p>`;
        updateBadges(0);
    }
}

async function confirmUser(userId, name) {
    if (!confirm(`Одобрить регистрацию "${name}"?`)) return;
    try {
        const resp = await apiFetch(
            `/api/users/${encodeURIComponent(userId)}/confirm`,
            { method: "PATCH" },
        );
        if (!resp.ok) throw new Error("Ошибка одобрения");
        toast(`Заявка «${name}» одобрена`);
        await renderRequests();
    } catch (e) {
        toast("Не удалось одобрить заявку", "err");
    }
}

async function rejectUser(userId, name) {
    if (!confirm(`Отклонить регистрацию "${name}"?`)) return;
    try {
        const resp = await apiFetch(
            `/api/users/${encodeURIComponent(userId)}`,
            { method: "DELETE" },
        );
        if (!resp.ok) throw new Error("Ошибка отклонения");
        toast(`Заявка «${name}» отклонена`, "err");
        await renderRequests();
    } catch (e) {
        toast("Не удалось отклонить заявку", "err");
    }
}

function updateBadges(count) {
    const badge = $("#pending-badge");
    if (badge) {
        badge.textContent = count;
        badge.style.display = count ? "inline" : "none";
    }
}
/* =========================================================
   СТРАНИЦА: ИСТОРИЯ ДОСТУПА
   ========================================================= */
Router.register(
    "log",
    "История доступа",
    "Все проходы через систему контроля доступа с распознаванием лиц",
    (container, ctx) => {
        let logs = [];
        let selectedDay = "today";
        let pollTimer = null;

        /* --- helpers: даты логов --- */
        function parseLogDate(createdAt) {
            if (!createdAt) return null;
            // created_at приходит как "YYYY-MM-DD HH:MM:SS" или "YYYY-MM-DD HH:MM:SS.ffffff"
            // Заменяем пробел на T для ISO-совместимости, чтобы new Date() работал во всех браузерах
            const iso = String(createdAt).replace(" ", "T");
            const d = new Date(iso);
            return isNaN(d.getTime()) ? null : d;
        }

        function dayKeyFor(date) {
            const now = new Date();
            const today = new Date(
                now.getFullYear(),
                now.getMonth(),
                now.getDate(),
            );
            const yesterday = new Date(today);
            yesterday.setDate(today.getDate() - 1);
            const dayBefore = new Date(today);
            dayBefore.setDate(today.getDate() - 2);
            const d = new Date(
                date.getFullYear(),
                date.getMonth(),
                date.getDate(),
            );
            if (d.getTime() === today.getTime()) return "today";
            if (d.getTime() === yesterday.getTime()) return "yesterday";
            if (d.getTime() === dayBefore.getTime())
                return "dayBeforeYesterday";
            return "older";
        }

        function dayLabel(key) {
            switch (key) {
                case "today":
                    return "Сегодня";
                case "yesterday":
                    return "Вчера";
                case "dayBeforeYesterday":
                    return "Позавчера";
                default:
                    return "Ещё раньше";
            }
        }

        function formatTime(date) {
            const pad = (n) => String(n).padStart(2, "0");
            return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
        }

        /* Дни, за которые есть логи (для рендера табов) */
        function availableDays() {
            const days = new Set();
            // "Сегодня" всегда виден, даже если за сегодня ещё нет записей
            days.add("today");
            for (const l of logs) {
                const d = parseLogDate(l.created_at);
                if (d) days.add(dayKeyFor(d));
            }
            return days;
        }

        function filterLogsByDay(day) {
            if (day === "older") {
                return logs.filter((l) => {
                    const d = parseLogDate(l.created_at);
                    return d && dayKeyFor(d) === "older";
                });
            }
            return logs.filter((l) => {
                const d = parseLogDate(l.created_at);
                return d && dayKeyFor(d) === day;
            });
        }

        function renderDayTabs() {
            if (!ctx.isCurrent()) return;
            const wrap = $("#day-tabs-container");
            if (!wrap) return;
            const focusedDay =
                document.activeElement && document.activeElement.dataset
                    ? document.activeElement.dataset.day
                    : null;
            const avail = availableDays();
            const order = ["today", "yesterday", "dayBeforeYesterday", "older"];
            let html = '<div class="day-tabs" role="tablist">';
            for (const key of order) {
                if (!avail.has(key)) continue;
                const status = selectedDay === key ? "active" : "";
                html += `<div class='day-tab ${status}' data-day="${key}" tabindex="0" role="tab" aria-selected="${selectedDay === key}">${dayLabel(key)}</div>`;
            }
            html += "</div>";
            wrap.innerHTML = html;
            wrap.querySelectorAll(".day-tab").forEach((tab) => {
                tab.addEventListener("click", () =>
                    window.selectDay(tab.dataset.day),
                );
            });
            if (focusedDay) {
                const el = wrap.querySelector(
                    `.day-tab[data-day="${focusedDay}"]`,
                );
                if (el) el.focus();
            }
        }

        /* Глобально, чтобы onclick из HTML мог вызвать */
        window.selectDay = (day) => {
            if (!ctx.isCurrent()) return;
            selectedDay = day;
            renderDayTabs();
            renderLogs();
            const active = container.querySelector(".day-tab.active");
            if (active) active.focus();
        };

        async function loadLogs() {
            try {
                const resp = await apiFetch("/api/admin/logs");
                if (!resp.ok) throw new Error("Ошибка загрузки");
                const newLogs = await resp.json();
                if (!ctx.isCurrent()) return;
                if (
                    newLogs.length !== logs.length ||
                    newLogs.some((l, i) => !logs[i] || l.id !== logs[i].id)
                ) {
                    logs = newLogs;
                    renderDayTabs();
                    renderLogs();
                }
            } catch (e) {
                // silently fail on poll errors
            }
        }

        function renderLogs() {
            const tbody = $("#logs-tbody");
            if (!tbody) return;
            const dayLogs = filterLogsByDay(selectedDay);

            if (dayLogs.length === 0) {
                tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#9ca3af;padding:24px">Записей за ${dayLabel(selectedDay)} нет</td></tr>`;
                return;
            }

            let html = "";
            let currentDayKey = null;

            for (const l of dayLogs) {
                const d = parseLogDate(l.created_at);
                const key = d ? dayKeyFor(d) : "older";
                const timeStr = d ? formatTime(d) : l.created_at || "—";

                if (key !== currentDayKey) {
                    currentDayKey = key;
                    html += `<tr class="day-separator"><td colspan="5">${dayLabel(key)}</td></tr>`;
                }

                const student =
                    l.name && l.surname
                        ? l.surname + " " + l.name
                        : l.userid || "—";
                const room = l.roomid ? l.roomid.slice(0, 8) : "—";
                const st = statusMap[l.status] || {
                    label: l.status,
                    class: "",
                };
                const fullDateTime = d
                    ? d.toLocaleString("ru-RU", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                      })
                    : l.created_at || "—";
                const simCell =
                    l.similarity !== null && l.similarity !== undefined
                        ? `<span class="status ${l.similarity >= 0.6 ? "ok" : "warn"}">${(l.similarity * 100).toFixed(0)}%</span>`
                        : `<span class="status" style="background:#e5e7eb;color:#6b7280">—</span>`;
                html += `
                    <tr>
                        <td>${escapeHtml(student)}</td>
                        <td>${escapeHtml(room)}</td>
                        <td title="${escapeHtml(fullDateTime)}">${escapeHtml(timeStr)}</td>
                        <td><span class="status ${escapeHtml(st.class)}">${escapeHtml(st.label)}</span></td>
                        <td>${simCell}</td>
                    </tr>
                `;
            }
            tbody.innerHTML = html;
        }

        const statusMap = {
            pass: { label: "Успешно", class: "ok" },
            denied: { label: "Отказ", class: "off" },
            not_found: { label: "Не найден", class: "" },
        };

        container.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>🕐 Журнал доступа</h3>
                    <button class="btn-secondary" onclick="exportLog()">📥 Экспорт CSV</button>
                </div>
                <div id="day-tabs-container"></div>
                <p class="kbd-hint">←/→ — переключение дня · Home/End — первый/последний</p>
                <table class="small-table">
                    <thead><tr><th>Студент</th><th>Помещение</th><th>Время</th><th>Результат</th><th>Уверенность</th></tr></thead>
                    <tbody id="logs-tbody"></tbody>
                </table>
            </div>
        `;

        renderDayTabs();
        renderLogs();

        function startPolling() {
            loadLogs();
            if (pollTimer) clearInterval(pollTimer);
            pollTimer = setInterval(loadLogs, 5000);
        }

        function stopPolling() {
            if (pollTimer) {
                clearInterval(pollTimer);
                pollTimer = null;
            }
        }

        startPolling();

        const unbind = KeyboardNav.bind(container, ".day-tab", {
            horizontal: true,
        });
        ctx.onCleanup(unbind);

        /* При уходе: остановить polling и убрать глобальные обработчики */
        ctx.onCleanup(() => {
            stopPolling();
            delete window.selectDay;
            delete window.exportLog;
        });

        window.exportLog = function exportLog() {
            const dayLogs = filterLogsByDay(selectedDay);
            if (!dayLogs || dayLogs.length === 0) {
                toast("Нет данных для экспорта", "err");
                return;
            }
            const rows = [
                ["Студент", "Помещение", "Время", "Результат", "Уверенность"],
            ];
            dayLogs.forEach((l) => {
                const student =
                    l.name && l.surname
                        ? l.surname + " " + l.name
                        : l.userid || "—";
                const room = l.roomid ? l.roomid : "—";
                const st = statusMap[l.status] || { label: l.status };
                const sim =
                    l.similarity !== null && l.similarity !== undefined
                        ? (l.similarity * 100).toFixed(0) + "%"
                        : "—";
                rows.push([student, room, l.created_at || "—", st.label, sim]);
            });
            const csv = rows.map((r) => r.join(";")).join("\n");
            const blob = new Blob(["\ufeff" + csv], {
                type: "text/csv;charset=utf-8",
            });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "access_log.csv";
            a.click();
            toast("Журнал экспортирован");
        };
    },
);

/* =========================================================
   СТРАНИЦА: УСТРОЙСТВА
   ========================================================= */
Router.register(
    "devices",
    "Управление устройствами",
    "Камеры и контроллеры системы контроля доступа",
    (container, ctx) => {
        const pingState = new Map();
        let hubState = "idle";

        const hubLabels = {
            idle: ["Mercure: ожидание", ""],
            connecting: ["Mercure: подключение…", ""],
            connected: ["Mercure: подключён", "ok"],
            reconnecting: ["Mercure: переподключение…", "off"],
            error: ["Mercure: недоступен", "off"],
            unsupported: ["Mercure: SSE не поддерживается", "off"],
        };

        function pingBadge(state) {
            if (!state) return { text: "—", cls: "" };
            if (state.status === "sending")
                return { text: "Отправлен…", cls: "" };
            if (state.status === "ok")
                return { text: `Онлайн · ${state.latency} мс`, cls: "ok" };
            if (state.status === "timeout")
                return { text: "Нет ответа", cls: "off" };
            return { text: "Ошибка отправки", cls: "off" };
        }

        function render() {
            const devices = LiveDevices.list();
            const [hubText, hubCls] = hubLabels[hubState] || hubLabels.idle;
            const activeDevice =
                document.activeElement && document.activeElement.closest
                    ? document.activeElement.closest(".device")
                    : null;
            const focusedDevice =
                activeDevice && activeDevice.dataset.device
                    ? activeDevice.dataset.device
                    : null;

            container.innerHTML = `
            <div class="card">
                <div class="card-header">
                    <h3>💻 Устройства</h3>
                    <div style="display:flex;gap:10px;align-items:center">
                        <span class="status ${devices.length ? "ok" : "off"}">● ${devices.length} в сети</span>
                        <span class="status ${hubCls}">${hubText}</span>
                    </div>
                </div>
                <p class="kbd-hint">↑/↓ — выбор устройства · Enter — пинг</p>
                <div class="devices">
                ${
                    devices.length
                        ? devices
                              .map((d) => {
                                  const b = pingBadge(pingState.get(d.id));
                                  return `
                    <div class="device" data-device="${escapeHtml(d.id)}">
                        <div class="camera-thumb">📷</div>
                        <div class="device-info">
                            <b>${escapeHtml(d.name)}</b>
                            <small class="device-id" title="${escapeHtml(d.host ? d.host + " · " : "")}id: ${escapeHtml(d.id)}">${d.host ? escapeHtml(d.host) + " · " : ""}id: ${escapeHtml(d.id)}</small>
                        </div>
                        <div style="display:flex;flex-direction:column;gap:8px;align-items:flex-end">
                            <button class="btn-secondary" data-ping="${escapeHtml(d.id)}">📡 Пинг</button>
                            <span class="status ${b.cls}" data-ping-status="${escapeHtml(d.id)}" style="${b.cls ? "" : "background:#e5e7eb;color:#6b7280"}">${escapeHtml(b.text)}</span>
                        </div>
                    </div>`;
                              })
                              .join("")
                        : `
                    <div style="padding:16px 0;color:#6b7280">
                        <p style="margin:0 0 8px">Нет подключённых устройств.</p>
                        <p style="margin:0;font-size:13px">Запустите агент на устройстве:
                            <code>python3 IoT/device_agent.py --device-id d1</code>
                        </p>
                    </div>`
                }
                </div>
                <p style="color:#6b7280;font-size:13px;margin-top:14px">
                    Список строится по heartbeat-событиям из Mercure: показываются только реально
                    запущенные агенты. IP устройств серверу не нужен.
                </p>
            </div>`;

            container.querySelectorAll("[data-ping]").forEach((btn) => {
                btn.addEventListener("click", () =>
                    LiveDevices.ping(btn.dataset.ping),
                );
            });

            KeyboardNav.makeFocusable(container, ".device");
            if (focusedDevice) {
                const el = Array.from(
                    container.querySelectorAll(".device"),
                ).find((d) => d.dataset.device === focusedDevice);
                if (el) el.focus();
            }
        }

        const unsubChange = LiveDevices.onChange(render);
        const unsubPing = LiveDevices.onPing((e) => {
            pingState.set(e.deviceId, e);
            render();
        });
        const unsubStatus = LiveDevices.onStatus((s) => {
            hubState = s;
            render();
        });

        LiveDevices.acquire();
        render();

        const unbind = KeyboardNav.bind(container, ".device", {
            onActivate: (device) => {
                const btn = device.querySelector("[data-ping]");
                if (btn) btn.click();
            },
        });
        ctx.onCleanup(unbind);

        ctx.onCleanup(() => {
            unsubChange();
            unsubPing();
            unsubStatus();
            LiveDevices.release();
        });
    },
);

/* Запуск роутера после загрузки всех скриптов */
document.addEventListener("DOMContentLoaded", () => {
    Router.init();
});
