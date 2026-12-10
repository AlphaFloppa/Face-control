/* =========================================================
   РОУТЕР админ-панели (hash-based)
   =========================================================
   Каждой функции рендера передаётся контекст ctx:
     ctx.page                       — имя текущего роута
     ctx.isCurrent()                — false, если пользователь уже ушёл со страницы
     ctx.onCleanup(fn)              — fn вызывается при уходе со страницы
   Это нужно, чтобы асинхронный рендер (await fetch) не перезаписал
   контейнер чужой страницы и чтобы polling старых страниц не продолжал работать.
   ========================================================= */
const Router = (() => {
    const routes = new Map();
    let current = null;

    let container = null;
    let titleEl = null;
    let subtitleEl = null;

    /* Токен активного рендера + функции очистки текущей страницы */
    let renderToken = 0;
    let cleanups = [];

    function resolveElements() {
        container = document.getElementById("page-container");
        titleEl = document.getElementById("page-title");
        subtitleEl = document.getElementById("page-subtitle");
    }

    /**
     * Зарегистрировать роут.
     * @param {string} name      имя роута (соответствует data-page в ссылках и location.hash)
     * @param {string} title     заголовок страницы
     * @param {string} subtitle  подзаголовок (HTML)
     * @param {Function} renderFn функция рендера (container, ctx)
     */
    function register(name, title, subtitle, renderFn) {
        routes.set(name, { title, subtitle, render: renderFn });
    }

    function highlight(name) {
        document.querySelectorAll("#nav a").forEach(a => {
            const active = a.dataset.page === name;
            a.classList.toggle("active", active);
            if (active) a.setAttribute("aria-current", "page");
            else a.removeAttribute("aria-current");
        });
    }

    function runCleanups() {
        const list = cleanups;
        cleanups = [];
        for (const fn of list) {
            try { fn(); } catch (e) { console.warn("[Router] cleanup error:", e); }
        }
    }

    /**
     * Переключиться на роут по имени.
     * Не рендерит повторно, если уже на этом роуте.
     */
    function navigate(name) {
        let route = routes.get(name);
        if (!route) {
            console.warn("[Router] unknown route:", name);
            name = "dashboard";
            route = routes.get(name);
        }
        if (!route) return;

        /* Уже на этом роуте и хеш совпадает — не рендерим повторно */
        if (current === name && location.hash === "#" + name) return;

        /* Останавливаем старую страницу (polling, таймеры) ДО смены роута */
        runCleanups();

        current = name;
        const token = ++renderToken;

        if (titleEl) titleEl.textContent = route.title;
        if (subtitleEl) subtitleEl.innerHTML = route.subtitle;

        highlight(name);

        /* Обновить hash без прокрутки страницы */
        const targetHash = "#" + name;
        if (location.hash !== targetHash) {
            history.replaceState(null, null, targetHash);
        }

        if (container) container.innerHTML = "";

        const ctx = {
            page: name,
            isCurrent: () => token === renderToken,
            onCleanup: (fn) => {
                if (typeof fn !== "function") return;
                /* Если со страницы уже ушли — выполняем сразу */
                if (token !== renderToken) {
                    try { fn(); } catch (e) { console.warn("[Router] cleanup error:", e); }
                    return;
                }
                cleanups.push(fn);
            }
        };

        try {
            route.render(container, ctx);
        } catch (e) {
            console.error("[Router] render error:", e);
        }
    }

    function init() {
        resolveElements();
        const hash = location.hash.replace(/^#/, "");
        navigate(routes.has(hash) ? hash : "dashboard");

        window.addEventListener("hashchange", () => {
            const name = location.hash.replace(/^#/, "");
            /* Пустой hash не должен переключать на дашборд */
            if (name === "") {
                if (current) history.replaceState(null, null, "#" + current);
                return;
            }
            navigate(routes.has(name) ? name : "dashboard");
        });
    }

    return { register, navigate, init, current: () => current };
})();
