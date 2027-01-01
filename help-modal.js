// ==========================================
// HELP-MODAL.JS - Botón «?» en los paneles y modal con la explicación de cada botón o herramienta
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Qué hace:
//   Añade un botón «?» en la cabecera de cada panel lateral (junto a la ✕) y, al pulsarlo, abre un modal con las
//   explicaciones de ese panel. Los textos viven en help-data.js (window.PLANNER_HELP_DATA), una clave por panel.
//
// Cómo añadir la ayuda de otro panel:
//   1. Crear su clave en help-data.js (formato idéntico al de guide-data.js: cabeceras y elementos con icono, título y desc).
//   2. Añadir una línea a TARGETS (abajo): { panel: 'id-del-panel', key: 'clave' }. La clave puede ser una función que
//      devuelva el nombre (así «Gestión de ruta» abre una ayuda distinta según la pestaña activa).
//   Las claves 'orux-*' (analizador de OruxMaps) se muestran en rojo Orux; el resto, en cian (ver THEMES).
//   El botón se inserta solo: junto a la ✕ de la cabecera del panel (si la cabecera tiene título, se agrupan «?» y ✕ a la derecha).
//
// API: window.HelpModal = { open(clave), close(), has(clave) }
//   Sin dependencias salvo window.PLANNER_HELP_DATA. Solo muestra texto plano (textContent), nunca HTML.
// ------------------------------------------------------------------
(function () {
    'use strict';
    if (window.HelpModal) return;

    const ICON_HELP = 'ui-icons/fi-rr-interrogation.svg';
    // Colores del modal: cian del planificador y rojo OruxMaps (el mismo ACCENT de orux-analyzer.js)
    const THEMES = {
        planner: { accent: '#00e5ff', border: 'rgba(0,229,255,.4)', tint: 'brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg)' },
        orux: { accent: '#ff3b30', border: 'rgba(255,59,48,.4)', tint: 'brightness(0) saturate(100%) invert(28%) sepia(97%) saturate(1778%) hue-rotate(343deg)' }
    };
    let theme = THEMES.planner;
    const TARGETS = [
        { panel: 'side-panel-maps', key: 'maps' },
        { panel: 'side-panel-profiles', key: 'profiles' },
        { panel: 'side-panel-planner-options', key: 'general' },
        { panel: 'side-panel-points-list', key: () => (window.RoutePlanner && window.RoutePlanner.activeTab) || 'points' }
    ];

    let overlay = null, boxEl = null, headIcon = null, titleEl = null, bodyEl = null;
    const data = () => window.PLANNER_HELP_DATA || {};
    const has = (k) => !!data()[k];

    function el(tag, css, text) {
        const e = document.createElement(tag);
        if (css) e.style.cssText = css;
        if (text != null) e.textContent = text;
        return e;
    }
    function icon(src, size) {
        const i = document.createElement('img');
        i.src = src; i.alt = ''; i.width = size; i.height = size;
        i.style.cssText = 'flex-shrink:0;filter:' + theme.tint;
        return i;
    }

    function build() {
        if (overlay) return;
        overlay = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.75);backdrop-filter:blur(4px);z-index:20100;display:none;align-items:center;justify-content:center;padding:20px;');
        overlay.id = 'om-help-modal';
        boxEl = el('div', 'background:#18181b;border:1px solid ' + theme.border + ';border-radius:16px;width:100%;max-width:420px;max-height:85vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,.5);');
        const head = el('div', 'padding:14px 18px;border-bottom:1px solid rgba(255,255,255,.1);display:flex;align-items:center;justify-content:space-between;gap:10px;');
        const left = el('div', 'display:flex;align-items:center;gap:10px;min-width:0;');
        headIcon = icon(ICON_HELP, 20);
        left.appendChild(headIcon);
        titleEl = el('h3', 'margin:0;color:' + theme.accent + ';font-size:1.05rem;font-family:sans-serif;');
        left.appendChild(titleEl);
        const x = el('button', 'background:transparent;border:none;color:#fff;font-size:1.2rem;cursor:pointer;padding:4px;', '✕');
        x.type = 'button'; x.setAttribute('aria-label', 'Cerrar ayuda');
        x.addEventListener('click', close);
        head.appendChild(left); head.appendChild(x);
        bodyEl = el('div', 'padding:16px 18px 20px;overflow-y:auto;display:flex;flex-direction:column;gap:14px;color:#ddd;font-family:sans-serif;');
        boxEl.appendChild(head); boxEl.appendChild(bodyEl);
        overlay.appendChild(boxEl);
        // Que ningún gesto sobre el modal llegue a los paneles o al mapa de debajo
        ['click', 'touchstart', 'pointerdown', 'mousedown'].forEach(t => overlay.addEventListener(t, (e) => e.stopPropagation()));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
        document.body.appendChild(overlay);
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && overlay.style.display !== 'none') { e.stopImmediatePropagation(); close(); } }, true);
    }

    function fill(entry) {
        titleEl.textContent = entry.title || 'Ayuda';
        bodyEl.textContent = '';
        (entry.sections || []).forEach((s) => {
            if (s.isHeader) {
                const h = el('div', 'display:flex;align-items:center;gap:8px;margin-top:6px;padding-top:12px;border-top:1px solid rgba(255,255,255,.1);');
                h.className = 'om-help-header';
                if (s.icon) h.appendChild(icon(s.icon, 16));
                h.appendChild(el('span', 'color:' + theme.accent + ';font-size:.74rem;font-weight:bold;letter-spacing:.08em;text-transform:uppercase;', s.title));
                bodyEl.appendChild(h);
                return;
            }
            const row = el('div', 'display:flex;gap:12px;align-items:flex-start;');
            row.className = 'om-help-item';
            const ic = s.icon ? icon(s.icon, 20) : el('span', 'width:20px;flex-shrink:0;');
            ic.style.marginTop = '2px';
            const txt = el('div', 'display:flex;flex-direction:column;gap:3px;min-width:0;');
            txt.appendChild(el('div', 'color:#fff;font-size:.88rem;font-weight:bold;', s.title));
            if (s.desc) txt.appendChild(el('div', 'color:#bbb;font-size:.82rem;line-height:1.45;', s.desc));
            row.appendChild(ic); row.appendChild(txt);
            bodyEl.appendChild(row);
        });
        // Primer encabezado: sin separación superior
        const first = bodyEl.firstElementChild;
        if (first && first.className === 'om-help-header') { first.style.borderTop = 'none'; first.style.paddingTop = '0'; first.style.marginTop = '0'; }
    }

    function applyTheme(key) {
        theme = String(key).startsWith('orux-') ? THEMES.orux : THEMES.planner;
        boxEl.style.borderColor = theme.border;
        titleEl.style.color = theme.accent;
        headIcon.style.filter = theme.tint;
    }

    function open(key) {
        build();
        applyTheme(key);
        const entry = data()[key];
        fill(entry || { title: 'Ayuda', sections: [{ icon: ICON_HELP, title: 'Ayuda en preparación', desc: 'La explicación de esta sección estará disponible pronto.' }] });
        overlay.style.display = 'flex';
        bodyEl.scrollTop = 0;
    }
    function close() { if (overlay) overlay.style.display = 'none'; }

    // ---------------- Botones «?» en las cabeceras ----------------
    function makeButton(target) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'drawer-close-btn om-help-btn';
        b.title = 'Ayuda de este panel';
        b.setAttribute('aria-label', 'Ayuda de este panel');
        b.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:0;';
        b.appendChild(icon(ICON_HELP, 16));
        ['click', 'touchstart', 'pointerdown'].forEach(t => b.addEventListener(t, (e) => e.stopPropagation()));
        b.addEventListener('click', () => open(typeof target.key === 'function' ? target.key() : target.key));
        return b;
    }
    function install(target) {
        const panel = document.getElementById(target.panel);
        if (!panel || panel.querySelector('.om-help-btn')) return;
        const header = panel.querySelector('.side-drawer-header');
        const closeBtn = header && header.querySelector('.drawer-close-btn:last-of-type');
        if (!closeBtn) return;
        const parent = closeBtn.parentElement;
        const btn = makeButton(target);
        const onlyButtons = Array.from(parent.children).every(c => c.tagName === 'BUTTON');
        if (onlyButtons) {
            // La ✕ ya va agrupada con otros botones (p. ej. ✓ y ✕ en perfiles): el «?» se coloca el primero del grupo
            parent.insertBefore(btn, parent.firstElementChild);
            parent.style.alignItems = 'center';
        } else {
            // Cabecera con título + ✕: se agrupan «?» y ✕ a la derecha para que el título siga a la izquierda
            const wrap = document.createElement('div');
            wrap.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;';
            parent.insertBefore(wrap, closeBtn);
            wrap.appendChild(btn);
            wrap.appendChild(closeBtn);
        }
    }
    function init() { TARGETS.forEach(install); }

    window.HelpModal = { open, close, has };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
