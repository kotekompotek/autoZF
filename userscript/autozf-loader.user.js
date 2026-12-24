// ==UserScript==
// @name         autoZF
// @namespace    https://github.com/kotekompotek/autoZF
// @version      1.27.0
// @description  Загрузчик autoZF: Tampermonkey сам скачивает свежую версию скрипта для «Зомби Фермы».
// @author       kotekompotek
// @icon         https://zombiefarm.top/apple-touch-icon.png
// @match        https://zombiefarm.top/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @connect      textdb.dev
// @homepageURL  https://github.com/kotekompotek/autoZF
// @supportURL   https://github.com/kotekompotek/autoZF/issues
// @updateURL    https://raw.githubusercontent.com/kotekompotek/autoZF/main/userscript/autozf-loader.user.js
// @downloadURL  https://raw.githubusercontent.com/kotekompotek/autoZF/main/userscript/autozf-loader.user.js
// @require      https://raw.githubusercontent.com/kotekompotek/autoZF/main/userscript/autozf.user.js
// ==/UserScript==

// Своего кода здесь нет: весь autoZF лежит в файле из строки @require, его скачивает и вставляет сам Tampermonkey.
// Чтобы новые версии приходили без нажатий, один раз поставьте в Tampermonkey: Настройки → «Внешние ресурсы» →
// «Интервал обновления» → «Всегда». Без этого код обновится вместе с загрузчиком, обычно раз в день.
// Имя и namespace те же, что у autozf.user.js, поэтому загрузчик встаёт на место прежнего скрипта, а не рядом с ним.
// Номер версии здесь всегда равен номеру в autozf.user.js: с его ростом Tampermonkey при своей обычной проверке заново
// скачивает файл из @require, даже если «Всегда» не включено.
