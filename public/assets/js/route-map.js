/**
 * Интерактивная карта направлений из Белгорода по России (Leaflet).
 *
 * Возможности:
 *  — векторная тёмная подложка Natural Earth с русскими подписями и контурами регионов;
 *  — детальные тайлы OpenStreetMap при приближении (автоматические подписи городов и райцентров);
 *  — декоративные золотые дуги возможных направлений из Белгорода (не автомобильные маршруты)
 *    и подписи городов без наложений;
 *  — постепенное раскрытие маркеров и подписей при приближении, кластеры на компактных экранах;
 *  — поиск любого города или населённого пункта России через Nominatim
 *    (nominatim.openstreetmap.org, без API-ключа) с дебаунсом, кэшем и ограничением частоты;
 *  — панель города, «Уточнить поездку», WhatsApp, возврат к Белгороду и ко всей России.
 *
 * Автомобильная маршрутизация, расстояние и время в пути не используются.
 *
 * Данные: public/assets/data/routes.json, public/assets/data/basemap.json.
 * Стили: public/assets/css/route-map.css.
 */
(function () {
  'use strict';

  // ?v=3 сбрасывает старые версии файлов из кеша браузеров после обновления сайта
  var ROUTES_URL = 'assets/data/routes.json?v=3';
  var BASEMAP_URL = 'assets/data/basemap.json?v=2';

  // Детальная карта OpenStreetMap для приближенных масштабов: тайлы автоматически
  // показывают города, районные центры и другие населённые пункты с подписями.
  // На отдалённом масштабе остаётся векторная подложка Natural Earth.
  var OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var OSM_TILE_MIN_ZOOM = 5;
  var MAP_MAX_ZOOM = 10;

  // На компактных экранах (смартфоны и планшеты) интерактивные маркеры группируются
  // в кластеры, чтобы точки не перекрывали друг друга; на десктопе композиция прежняя.
  var COMPACT_MAP_MAX_WIDTH = 820;
  var CLUSTER_MAX_ZOOM = 6;
  var PRIMARY_CITY_LIMIT = 26;

  // Порядок значимости городов для подписей и выбора главного города кластера.
  // Используются только названия существующих направлений; координаты не меняются.
  var CITY_SIGNIFICANCE_ORDER = [
    'Москва', 'Санкт-Петербург', 'Новосибирск', 'Екатеринбург', 'Казань',
    'Нижний Новгород', 'Челябинск', 'Самара', 'Омск', 'Ростов-на-Дону',
    'Уфа', 'Красноярск', 'Воронеж', 'Пермь', 'Волгоград', 'Краснодар',
    'Саратов', 'Тюмень', 'Иркутск', 'Хабаровск', 'Владивосток', 'Ярославль',
    'Махачкала', 'Томск', 'Оренбург', 'Кемерово', 'Рязань', 'Астрахань',
    'Пенза', 'Липецк', 'Тула', 'Курск', 'Ставрополь', 'Ульяновск', 'Тверь',
    'Брянск', 'Иваново', 'Симферополь', 'Архангельск', 'Владимир', 'Чита',
    'Калуга', 'Смоленск', 'Вологда', 'Курган', 'Орёл', 'Мурманск', 'Тамбов',
    'Владикавказ', 'Грозный', 'Петрозаводск', 'Кострома', 'Севастополь',
    'Йошкар-Ола', 'Саранск', 'Чебоксары', 'Ижевск', 'Псков', 'Великий Новгород',
    'Киров', 'Магадан', 'Якутск'
  ];
  var CITY_SIGNIFICANCE = {};
  CITY_SIGNIFICANCE_ORDER.forEach(function (name, index) {
    CITY_SIGNIFICANCE[name] = index + 1;
  });

  // Публичный геокодер Nominatim (OpenStreetMap). Бесплатный сервис без SLA:
  // запросы ограничены по частоте, результаты кэшируются. Для замены сервиса
  // достаточно изменить endpoint и функцию normalizeGeocoderResults().
  var GEOCODER = {
    endpoint: 'https://nominatim.openstreetmap.org/search',
    countryCodes: 'ru',
    limit: 8,
    maxResults: 6,
    minQueryLength: 3,
    debounceMs: 700,
    minIntervalMs: 1100,
    timeoutMs: 12000,
    cacheTtlMs: 24 * 60 * 60 * 1000,
    cachePrefix: 'route-map:geocode:v1:',
    maxCacheEntries: 60
  };

  // Пороги раскрытия подписей (векторная подложка, без тайлов OSM)
  var MAJOR_LABELS_MIN_ZOOM = 1.25;
  var PRIMARY_LABELS_MIN_ZOOM = 3.8;
  var ALL_LABELS_MIN_ZOOM = 4.5;

  // Пороги постепенного раскрытия маркеров на десктопе:
  // дальний обзор — только ключевые города, при приближении добавляются остальные.
  var DESKTOP_SECOND_TIER_ZOOM = 4.0;
  var DESKTOP_THIRD_TIER_ZOOM = 4.5;
  var DESKTOP_ALL_MARKERS_ZOOM = 5.0;

  // Дуги — исключительно декоративная визуализация возможных направлений.
  // Тонкие, полупрозрачные, без изображения автомобильных дорог; на тайлах OSM ещё незаметнее.
  var ARC_STYLES = {
    base: { color: '#D4AF37', weight: 0.78, opacity: 0.28 },
    hover: { color: '#E5C158', weight: 1.25, opacity: 0.82 },
    selected: { color: '#FFD86B', weight: 1.35, opacity: 0.84 },
    dim: { color: '#B8952C', weight: 0.55, opacity: 0.07 },
    dimHover: { color: '#D4AF37', weight: 0.9, opacity: 0.36 }
  };

  // Приближенный масштаб (зум 2.5–5): линий на экране больше, поэтому они ещё прозрачнее.
  var MID_ARC_STYLES = {
    base: { color: '#D4AF37', weight: 0.7, opacity: 0.21 },
    hover: { color: '#E5C158', weight: 1.2, opacity: 0.78 },
    selected: { color: '#FFD86B', weight: 1.3, opacity: 0.78 },
    dim: { color: '#B8952C', weight: 0.5, opacity: 0.05 },
    dimHover: { color: '#D4AF37', weight: 0.85, opacity: 0.32 }
  };

  // На детальной карте OSM дуги направлений делаем самыми ненавязчивыми, чтобы не перекрывать
  // названия городов и не выглядеть как автомобильный маршрут; при наведении или выборе
  // города дуга лишь мягко подсвечивается.
  var TILE_ARC_STYLES = {
    base: { color: '#D4AF37', weight: 0.55, opacity: 0.06 },
    hover: { color: '#E5C158', weight: 1.2, opacity: 0.42 },
    selected: { color: '#E5C158', weight: 1.2, opacity: 0.4 },
    dim: { color: '#B8952C', weight: 0.45, opacity: 0.022 },
    dimHover: { color: '#D4AF37', weight: 0.8, opacity: 0.22 }
  };

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function buildWhatsAppUrl(message) {
    if (window.SITE_APP && typeof window.SITE_APP.buildWhatsAppUrl === 'function') {
      return window.SITE_APP.buildWhatsAppUrl(message);
    }
    var config = window.SITE_CONFIG || {};
    var number = String(config.whatsappNumber || '').replace(/[^\dXx]/g, '');
    return 'https://wa.me/' + number + '?text=' + encodeURIComponent(message || config.whatsappMessage || '');
  }

  function showLoadError(root, loadingEl, message) {
    if (loadingEl) {
      loadingEl.classList.remove('is-hidden');
      loadingEl.classList.add('is-error');
      loadingEl.textContent = message;
    }
    if (root) root.classList.add('route-map--error');
  }

  function fetchJson(url) {
    return fetch(url, { headers: { 'Accept': 'application/json' } }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    });
  }

  function markerHtml(city, isOrigin) {
    var name = escapeHtml(city.name);
    if (isOrigin) {
      return '<span class="route-marker route-marker--origin" aria-hidden="true">' +
        '<span class="route-marker__ring"></span>' +
        '<span class="route-marker__ring route-marker__ring--delay"></span>' +
        '<span class="route-marker__dot"></span>' +
        '<span class="route-marker__label route-marker__label--origin">' + name + '</span>' +
        '</span>';
    }
    return '<span class="route-marker" aria-hidden="true">' +
      '<span class="route-marker__dot"></span>' +
      '<span class="route-marker__label">' + name + '</span>' +
      '</span>';
  }

  /**
   * Точки квадратичной дуги Белгород → город (декоративная визуализация направлений).
   * Это не автомобильный маршрут и не дорога: плавная кривая показывает связь города с Белгородом.
   */
  function buildArcPoints(origin, city) {
    var dLng = city.lng - origin.lng;
    var dLat = city.lat - origin.lat;
    var dist = Math.sqrt(dLng * dLng + dLat * dLat);
    if (dist < 0.001) return [[origin.lat, origin.lng], [city.lat, city.lng]];

    // Единое направление изгиба (влево от направления движения) + ограничение амплитуды
    var nx = -dLat / dist;
    var ny = dLng / dist;
    var bend = Math.min(10, dist * 0.11);
    var ctrlLat = (origin.lat + city.lat) / 2 + ny * bend;
    var ctrlLng = (origin.lng + city.lng) / 2 + nx * bend;

    var steps = dist > 40 ? 28 : (dist > 10 ? 20 : 12);
    var points = [];
    for (var i = 0; i <= steps; i += 1) {
      var t = i / steps;
      var k = 1 - t;
      points.push([
        k * k * origin.lat + 2 * k * t * ctrlLat + t * t * city.lat,
        k * k * origin.lng + 2 * k * t * ctrlLng + t * t * city.lng
      ]);
    }
    return points;
  }

  // ---------- Поиск населённых пунктов (Nominatim) ----------

  var SETTLEMENT_TYPE_LABELS = {
    city: 'город',
    town: 'город',
    village: 'село',
    hamlet: 'деревня'
  };

  var geocodeMemoryCache = {};

  function normalizeSearchQuery(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function normalizeMatchText(value) {
    return normalizeSearchQuery(value).toLowerCase().replace(/ё/g, 'е');
  }

  function cacheKeyForQuery(query) {
    return normalizeMatchText(query);
  }

  function readGeocodeCache(queryKey) {
    var entry = geocodeMemoryCache[queryKey];
    if (!entry) {
      try {
        var raw = window.localStorage.getItem(GEOCODER.cachePrefix + queryKey);
        if (raw) entry = JSON.parse(raw);
      } catch (error) {
        entry = null;
      }
      if (entry) geocodeMemoryCache[queryKey] = entry;
    }
    if (!entry || !Array.isArray(entry.items) || !isFinite(entry.time)) return null;
    if (Date.now() - entry.time > GEOCODER.cacheTtlMs) return null;
    return entry.items;
  }

  function writeGeocodeCache(queryKey, items) {
    var entry = { time: Date.now(), items: items };
    geocodeMemoryCache[queryKey] = entry;
    try {
      var prefix = GEOCODER.cachePrefix;
      var keys = [];
      for (var i = 0; i < window.localStorage.length; i += 1) {
        var key = window.localStorage.key(i);
        if (key && key.indexOf(prefix) === 0) keys.push(key);
      }
      if (keys.length >= GEOCODER.maxCacheEntries) {
        keys.map(function (cacheKey) {
          var raw = null;
          try { raw = JSON.parse(window.localStorage.getItem(cacheKey) || 'null'); } catch (error) { raw = null; }
          return { key: cacheKey, time: raw && isFinite(raw.time) ? raw.time : 0 };
        }).sort(function (a, b) { return a.time - b.time; })
          .slice(0, keys.length - GEOCODER.maxCacheEntries + 1)
          .forEach(function (record) {
            try { window.localStorage.removeItem(record.key); } catch (error) { /* ignore */ }
          });
      }
      window.localStorage.setItem(prefix + queryKey, JSON.stringify(entry));
    } catch (error) {
      /* localStorage недоступен — остаётся кэш в памяти */
    }
  }

  // Отсекаем нерелевантные подсказки (например, «Королёв» на запрос «Калининград»),
  // но допускаем опечатки в окончании по общему началу слова.
  function matchesSearchName(placeName, query) {
    var normalizedName = normalizeMatchText(placeName);
    var normalizedQuery = normalizeMatchText(query);
    if (!normalizedName || !normalizedQuery) return false;
    if (normalizedName.indexOf(normalizedQuery) !== -1) return true;
    if (normalizedQuery.indexOf(normalizedName) !== -1) return true;
    var prefixLength = Math.min(4, normalizedName.length, normalizedQuery.length);
    return prefixLength >= 3 && normalizedName.slice(0, prefixLength) === normalizedQuery.slice(0, prefixLength);
  }

  // Nominatim возвращает и населённые пункты (place), и границы (boundary).
  // Оставляем только города/сёла/деревни; улицы, магазины, реки и районы отбрасываем.
  function nominatimResultToPlace(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var cls = raw.category || raw.class || '';
    var type = raw.type || '';
    var addressType = raw.addresstype || type;
    var rank = Number(raw.place_rank) || 0;
    var typeLabel = SETTLEMENT_TYPE_LABELS[type] || SETTLEMENT_TYPE_LABELS[addressType] || '';
    var isSettlementPlace = cls === 'place' && Boolean(SETTLEMENT_TYPE_LABELS[type]);
    var isSettlementBoundary = cls === 'boundary' && type === 'administrative' && Boolean(SETTLEMENT_TYPE_LABELS[addressType]) && rank >= 16;
    if (!isSettlementPlace && !isSettlementBoundary) return null;

    var lat = Number(raw.lat);
    var lng = Number(raw.lon);
    if (!isFinite(lat) || !isFinite(lng)) return null;

    var name = raw.name || (raw.namedetails && raw.namedetails['name:ru']) || '';
    if (!name) name = String(raw.display_name || '').split(',')[0].trim();
    if (!name) return null;

    var address = raw.address || {};
    var state = address.state || address.region || '';
    var county = address.county || address.district || '';

    // Калининград и Калининградская область исключены из направлений на карте
    if (normalizeMatchText(name) === 'калининград' || normalizeMatchText(state).indexOf('калининградск') !== -1) return null;

    var regionParts = [];
    if (state) regionParts.push(state);
    var normalizedName = normalizeMatchText(name);
    var normalizedState = normalizeMatchText(state);
    var normalizedCounty = normalizeMatchText(county);
    if (county && normalizedCounty !== normalizedName && normalizedCounty !== normalizedState && normalizedCounty.indexOf(normalizedName) === -1) {
      regionParts.push(county);
    }
    var regionLine = regionParts.join(' · ') || 'Россия';

    var id = raw.osm_type && raw.osm_id
      ? raw.osm_type + ':' + raw.osm_id
      : (raw.place_id ? 'place:' + raw.place_id : lat.toFixed(4) + ',' + lng.toFixed(4));

    return {
      id: String(id),
      name: String(name),
      regionLine: regionLine,
      typeLabel: typeLabel || 'населённый пункт',
      lat: lat,
      lng: lng
    };
  }

  function normalizeGeocoderResults(query, payload) {
    if (!Array.isArray(payload)) return [];
    var seenIds = {};
    var seenGeo = {};
    var places = [];
    for (var i = 0; i < payload.length; i += 1) {
      var place = nominatimResultToPlace(payload[i]);
      if (!place) continue;
      if (!matchesSearchName(place.name, query)) continue;
      var geoKey = normalizeMatchText(place.name) + '|' + normalizeMatchText(place.regionLine) + '|' + place.lat.toFixed(2) + ',' + place.lng.toFixed(2);
      if (seenIds[place.id] || seenGeo[geoKey]) continue;
      seenIds[place.id] = true;
      seenGeo[geoKey] = true;
      places.push(place);
      if (places.length >= GEOCODER.maxResults) break;
    }
    return places;
  }

  function buildGeocoderUrl(query) {
    return GEOCODER.endpoint +
      '?format=jsonv2' +
      '&q=' + encodeURIComponent(query) +
      '&countrycodes=' + encodeURIComponent(GEOCODER.countryCodes) +
      '&accept-language=ru' +
      '&addressdetails=1' +
      '&limit=' + GEOCODER.limit +
      '&featuretype=settlement';
  }

  function fetchGeocode(query, signal) {
    var options = { headers: { 'Accept': 'application/json' } };
    if (signal) options.signal = signal;
    return fetch(buildGeocoderUrl(query), options).then(function (response) {
      if (!response.ok) throw new Error('geocoder_http_' + response.status);
      return response.json();
    }).then(function (payload) {
      return normalizeGeocoderResults(query, payload);
    });
  }

  // ---------- Инициализация карты ----------

  function initMap(mapEl, root, data, basemap) {
    var L = window.L;
    var loadingEl = root.querySelector('[data-map-loading]');
    var panel = root.querySelector('[data-route-panel]');
    var panelTitle = root.querySelector('[data-route-title]');
    var panelRegion = root.querySelector('[data-route-region]');
    var panelText = root.querySelector('[data-route-text]');
    var panelClose = root.querySelector('[data-route-close]');
    var formLinks = Array.prototype.slice.call(root.querySelectorAll('[data-route-form]'));
    var waLink = root.querySelector('[data-route-whatsapp]');
    var layerNote = root.querySelector('[data-map-layer-note]');
    var overviewBtn = root.querySelector('[data-route-overview]');
    var homeBtn = root.querySelector('[data-map-home]');
    var fitBtn = root.querySelector('[data-map-fit]');
    var searchBox = root.querySelector('[data-map-search]');
    var searchInput = root.querySelector('[data-search-input]');
    var searchClear = root.querySelector('[data-search-clear]');
    var searchSubmit = root.querySelector('[data-search-submit]');
    var searchSpinner = root.querySelector('[data-search-spinner]');
    var searchStatus = root.querySelector('[data-search-status]');
    var searchResults = root.querySelector('[data-search-results]');

    var cities = Array.isArray(data && data.cities) ? data.cities : [];
    var origin = null;
    for (var i = 0; i < cities.length; i += 1) {
      if (cities[i].origin) { origin = cities[i]; break; }
    }
    if (!origin) origin = cities.filter(function (c) { return c.name === 'Белгород'; })[0];
    if (!origin || !cities.length) {
      showLoadError(root, loadingEl, 'Не удалось загрузить данные направлений. Обновите страницу.');
      return;
    }

    // Статистика рассчитывается из данных направлений (исключённые города не учитываются)
    var totalSubjects = cities.reduce(function (sum, c) { return sum + (Number(c.subjects) || 1); }, 0);
    var destinations = cities.length - 1;
    var subjectsEl = root.querySelector('[data-map-subjects]');
    var destEl = root.querySelector('[data-map-destinations]');
    if (subjectsEl) subjectsEl.textContent = String(totalSubjects);
    if (destEl) destEl.textContent = String(destinations);

    // На сенсорных экранах карта не перехватывает свайпы: вертикальный жест прокручивает
    // страницу, а масштаб меняется кнопками +/−, двойным касанием или щипком.
    // На устройствах с мышью перетаскивание карты остаётся доступным.
    var coarsePointer = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

    var map = L.map(mapEl, {
      zoomControl: false,
      attributionControl: false,
      dragging: !coarsePointer,
      minZoom: 1.25,
      maxZoom: MAP_MAX_ZOOM,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      // Колесо мыши над картой плавно приближает/отдаляет её относительно курсора;
      // за пределами карты колесо прокручивает страницу как обычно.
      scrollWheelZoom: true,
      wheelPxPerZoomLevel: 90,
      wheelDebounceTime: 40,
      worldCopyJump: false,
      fadeAnimation: !prefersReducedMotion(),
      zoomAnimation: !prefersReducedMotion(),
      markerZoomAnimation: !prefersReducedMotion()
    });

    L.control.zoom({
      position: 'topright',
      zoomInTitle: 'Приблизить',
      zoomOutTitle: 'Отдалить'
    }).addTo(map);

    // Панели слоёв: подложка → реки/озёра → тайлы OSM → декоративные дуги → геоподписи → маркеры городов
    var paneDefs = { basePane: 210, waterPane: 220, osmPane: 230, arcsPane: 300, labelPane: 430 };
    Object.keys(paneDefs).forEach(function (name) {
      var pane = map.createPane(name);
      pane.style.zIndex = String(paneDefs[name]);
      pane.style.pointerEvents = 'none';
    });

    // ---------- Детальные тайлы OpenStreetMap при приближении ----------

    var tileLayer = null;
    var tileErrors = 0;
    var tileLayerFailed = false;

    function areTilesActive() {
      return Boolean(tileLayer && !tileLayerFailed && map.getZoom() >= OSM_TILE_MIN_ZOOM);
    }

    function syncTileState() {
      root.classList.toggle('is-tiles-active', areTilesActive());
      root.classList.toggle('is-tiles-unavailable', tileLayerFailed);
      if (layerNote) layerNote.hidden = !tileLayerFailed;
    }

    if (typeof L.tileLayer === 'function') {
      tileLayer = L.tileLayer(OSM_TILE_URL, {
        pane: 'osmPane',
        minZoom: OSM_TILE_MIN_ZOOM,
        maxZoom: MAP_MAX_ZOOM,
        tileSize: 256,
        updateWhenZooming: false,
        keepBuffer: 2,
        className: 'route-osm-tile'
      });
      tileLayer.on('tileload', function () {
        tileErrors = 0;
      });
      tileLayer.on('tileerror', function () {
        if (tileLayerFailed) return;
        tileErrors += 1;
        if (tileErrors >= 4) {
          // Сервис тайлов недоступен: возвращаемся к векторной подложке Natural Earth
          // и сообщаем об этом ненавязчивой строкой под картой.
          tileLayerFailed = true;
          try { map.removeLayer(tileLayer); } catch (error) { /* ignore */ }
          syncTileState();
          refreshArcStyles();
          updateLabels();
        }
      });
      tileLayer.addTo(map);
    }

    // ---------- Векторная подложка Natural Earth (русские названия) ----------

    var geoLabels = [];

    if (basemap) {
      var baseRenderer = L.svg({ pane: 'basePane', padding: 0.7 });
      if (basemap.countries && basemap.countries.features) {
        L.geoJSON(basemap.countries, {
          pane: 'basePane',
          renderer: baseRenderer,
          interactive: false,
          style: function (feature) {
            var isRussia = feature.properties && feature.properties.iso === 'RUS';
            return {
              color: isRussia ? 'rgba(212,175,55,0.56)' : 'rgba(158,178,204,0.32)',
              weight: isRussia ? 1.1 : 0.7,
              opacity: 1,
              fillColor: isRussia ? '#121B25' : '#101720',
              fillOpacity: 1,
              lineJoin: 'round',
              className: 'country-boundary'
            };
          }
        }).addTo(map);
        map.eachLayer(function (layer) {
          if (layer._path && layer.options && layer.options.className === 'country-boundary') {
            L.DomUtil.addClass(layer._path, 'country-boundary');
          }
        });
      }

      // Границы регионов России (Natural Earth admin-1) — чуть заметнее на тёмном фоне
      if (basemap.regions && basemap.regions.features && basemap.regions.features.length) {
        var regionsLayer = L.geoJSON(basemap.regions, {
          pane: 'basePane',
          renderer: baseRenderer,
          interactive: false,
          style: function () {
            return {
              color: 'rgba(150,174,202,0.3)',
              weight: 0.6,
              opacity: 0.85,
              fill: false,
              lineJoin: 'round'
            };
          }
        }).addTo(map);
        regionsLayer.eachLayer(function (layer) {
          if (layer._path) L.DomUtil.addClass(layer._path, 'region-boundary');
          if (layer.eachLayer) {
            layer.eachLayer(function (sub) {
              if (sub._path) L.DomUtil.addClass(sub._path, 'region-boundary');
            });
          }
        });
      }

      var waterRenderer = L.svg({ pane: 'waterPane', padding: 0.7 });
      if (basemap.lakes && basemap.lakes.features && basemap.lakes.features.length) {
        L.geoJSON(basemap.lakes, {
          pane: 'waterPane',
          renderer: waterRenderer,
          interactive: false,
          style: function () {
            return { color: 'rgba(130,163,192,0.38)', weight: 0.7, fillColor: '#070B10', fillOpacity: 1 };
          }
        }).addTo(map);
      }
      if (basemap.rivers && basemap.rivers.features && basemap.rivers.features.length) {
        L.geoJSON(basemap.rivers, {
          pane: 'waterPane',
          renderer: waterRenderer,
          interactive: false,
          style: function () {
            return { color: 'rgba(124,164,194,0.44)', weight: 0.85, opacity: 0.8, fillOpacity: 0 };
          }
        }).addTo(map);
      }

      (basemap.labels || []).forEach(function (label) {
        if (!label || !label.name || !isFinite(label.lat) || !isFinite(label.lng)) return;
        var cls = 'geo-label-wrap geo-label-wrap--' + label.kind + (label.iso === 'RUS' ? ' geo-label-wrap--russia' : '');
        var html = '<span class="geo-label geo-label--' + label.kind + '">' + escapeHtml(label.name) + '</span>';
        var marker = L.marker([label.lat, label.lng], {
          pane: 'labelPane',
          icon: L.divIcon({ className: cls, html: html, iconSize: [0, 0], iconAnchor: [0, 0] }),
          interactive: false,
          keyboard: false
        }).addTo(map);
        geoLabels.push({ label: label, marker: marker });
      });
    }

    // ---------- Декоративные дуги направлений и маркеры городов ----------

    var arcsRenderer = L.svg({ pane: 'arcsPane', padding: 0.6 });

    var markers = [];
    var routes = [];
    var clusterLayer = L.layerGroup().addTo(map);
    var activeClusters = [];
    var activeCity = null;
    var hoverCity = null;
    var activeTrigger = null;
    var customMarkerEntry = null;

    // Состояние поиска населённых пунктов
    var searchTimer = null;
    var searchAbort = null;
    var searchRequestSeq = 0;
    var lastGeocodeAt = 0;
    var searchPlaces = [];
    var searchActiveIndex = -1;
    var searchComposing = false;

    cities.forEach(function (city) {
      var isOrigin = Boolean(city.origin);
      var line = null;

      if (!isOrigin) {
        line = L.polyline(buildArcPoints(origin, city), {
          pane: 'arcsPane',
          renderer: arcsRenderer,
          color: ARC_STYLES.base.color,
          weight: ARC_STYLES.base.weight,
          opacity: ARC_STYLES.base.opacity,
          lineCap: 'round',
          interactive: false,
          smoothFactor: 0.6,
          className: 'route-line'
        }).addTo(map);
      }

      var icon = L.divIcon({
        className: 'route-marker-wrap' +
          (isOrigin ? ' route-marker-wrap--origin' : '') +
          (!isOrigin && city.major ? ' route-marker-wrap--major' : ''),
        html: markerHtml(city, isOrigin),
        iconSize: isOrigin ? [38, 38] : [28, 28],
        iconAnchor: isOrigin ? [19, 19] : [14, 14]
      });

      var marker = L.marker([city.lat, city.lng], {
        icon: icon,
        keyboard: true,
        title: city.name + ' — ' + city.region,
        alt: city.name + ' — ' + city.region,
        riseOnHover: true,
        zIndexOffset: isOrigin ? 1000 : (city.major ? 200 : 0)
      }).addTo(map);

      var el = marker.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', city.name + ' — ' + city.region + '. Открыть информацию о направлении');
      }

      marker.on('click', function (event) {
        if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
        selectCity(city);
      });

      marker.on('mouseover', function () {
        if (hoverCity !== city) {
          hoverCity = city;
          refreshArcStyles();
        }
      });

      marker.on('mouseout', function () {
        if (hoverCity === city) {
          hoverCity = null;
          refreshArcStyles();
        }
      });

      city._marker = marker;
      city._line = line;
      markers.push({ city: city, marker: marker, line: line });
      if (line) routes.push({ city: city, line: line });
    });

    // ---------- Кластеризация интерактивных маркеров на компактных экранах ----------

    function isCompactLayout() {
      return mapEl.clientWidth < COMPACT_MAP_MAX_WIDTH;
    }

    function isPrimaryCity(city) {
      var rank = CITY_SIGNIFICANCE[city.name];
      return Boolean(city.origin || city.major || (rank != null && rank <= PRIMARY_CITY_LIMIT));
    }

    function setMarkerClusterHidden(entry, hidden) {
      if (!entry || !entry.city) return;
      if (entry.city.custom || entry.city.origin) return;
      var el = entry.marker.getElement();
      if (!el) return;
      el.classList.toggle('is-cluster-hidden', Boolean(hidden));
      if (hidden) {
        el.classList.remove('is-label-visible', 'is-label-left', 'is-label-right', 'is-label-below', 'is-label-side-right', 'is-label-side-left');
      }
    }

    function clusterRadiusForZoom(zoom) {
      if (zoom < 2) return 30;
      if (zoom < 3) return 31;
      if (zoom < 4) return 30;
      if (zoom < 5) return 27;
      return 25;
    }

    function clearClusterMarkers() {
      clusterLayer.clearLayers();
      activeClusters = [];
    }

    function clusterBubbleSize(count) {
      if (count >= 20) return 42;
      if (count >= 10) return 38;
      if (count >= 5) return 34;
      return 30;
    }

    function createClusterMarker(group) {
      var members = group.members;
      var count = members.length;
      var dominantEntry = members.slice().sort(function (a, b) {
        return cityPriority(a.entry.city) - cityPriority(b.entry.city);
      })[0].entry;
      var dominantCity = dominantEntry.city;
      var labelText = dominantCity.name;
      var size = clusterBubbleSize(count);
      var centerPoint = L.point(group.sumX / count, group.sumY / count);
      var latlng = map.containerPointToLatLng(centerPoint);
      var html = '<span class="route-cluster" aria-hidden="true">' +
        '<span class="route-cluster__badge" style="width:' + size + 'px;height:' + size + 'px;font-size:' + (size >= 38 ? 13 : 12) + 'px">' + count + '</span>' +
        '<span class="route-cluster__label">' + escapeHtml(labelText) + '</span>' +
        '</span>';
      var icon = L.divIcon({
        className: 'route-cluster-wrap',
        html: html,
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });
      var names = members.map(function (m) { return m.entry.city.name; });
      var title = 'Группа из ' + count + ' городов, включая ' + dominantCity.name + ' — нажмите, чтобы приблизить';
      var marker = L.marker(latlng, {
        icon: icon,
        keyboard: true,
        title: title,
        alt: title,
        riseOnHover: true,
        zIndexOffset: 500
      }).addTo(clusterLayer);
      var el = marker.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', title);
      }
      marker.on('click', function (event) {
        if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
        var bounds = L.latLngBounds(members.map(function (m) { return [m.entry.city.lat, m.entry.city.lng]; }));
        if (!bounds.isValid()) return;
        var currentZoom = map.getZoom();
        var fitZoom = map.getBoundsZoom(bounds, false, L.point(64, 64));
        var targetMax = Math.max(currentZoom + 1, Math.min(8, fitZoom));
        map.fitBounds(bounds, {
          paddingTopLeft: [30, 30],
          paddingBottomRight: [30, 30],
          maxZoom: targetMax,
          animate: !prefersReducedMotion(),
          duration: 0.65
        });
      });
      activeClusters.push({
        marker: marker,
        element: el,
        members: members,
        dominant: dominantCity,
        labelText: labelText,
        latlng: latlng,
        priority: cityPriority(dominantCity) - 0.5
      });
      // Для отладки/тестов: состав кластера без раскрытия внутренних ссылок наружу
      if (el) {
        el.setAttribute('data-cluster-count', String(count));
        el.setAttribute('data-cluster-cities', names.slice(0, 12).join(', '));
      }
    }

    // Десктоп: без кластеров, но с постепенным раскрытием маркеров по значимости и
    // проверкой пересечений в экранных пикселях — города остаются на реальных координатах.
    function desktopMarkerAllowed(city, zoom) {
      if (city.origin || city === activeCity) return true;
      if (zoom >= DESKTOP_ALL_MARKERS_ZOOM) return true;
      if (city.major) return true;
      var rank = CITY_SIGNIFICANCE[city.name];
      if (zoom >= DESKTOP_THIRD_TIER_ZOOM) return rank != null && rank <= 50;
      if (zoom >= DESKTOP_SECOND_TIER_ZOOM) return rank != null && rank <= 26;
      return false;
    }

    function updateDesktopMarkers() {
      var zoom = map.getZoom();
      var width = mapEl.clientWidth;
      var height = mapEl.clientHeight;
      var spacing = zoom < 4 ? 2 : (zoom < 5 ? 1 : 0.5);
      var ordered = markers.slice().sort(function (a, b) {
        return cityPriority(a.city) - cityPriority(b.city);
      });
      var shown = [];

      ordered.forEach(function (item) {
        var city = item.city;
        if (!city) return;
        if (city.custom) {
          // Населённый пункт из поиска всегда виден и получает увеличенную зону наведения
          setMarkerClusterHidden(item, false);
          var customPt = map.latLngToContainerPoint([city.lat, city.lng]);
          shown.push({ x: customPt.x, y: customPt.y, r: 8 });
          return;
        }
        if (city.origin || city === activeCity) {
          setMarkerClusterHidden(item, false);
          var fixedPt = map.latLngToContainerPoint([city.lat, city.lng]);
          shown.push({ x: fixedPt.x, y: fixedPt.y, r: city.origin ? 11 : 8 });
          return;
        }
        if (!desktopMarkerAllowed(city, zoom)) {
          setMarkerClusterHidden(item, true);
          return;
        }
        var pt = map.latLngToContainerPoint([city.lat, city.lng]);
        if (pt.x < -24 || pt.y < -24 || pt.x > width + 24 || pt.y > height + 24) {
          setMarkerClusterHidden(item, true);
          return;
        }
        var radius = city.major ? 6.5 : 6;
        var collides = shown.some(function (point) {
          return Math.hypot(pt.x - point.x, pt.y - point.y) < radius + point.r + spacing;
        });
        if (collides) {
          setMarkerClusterHidden(item, true);
          return;
        }
        setMarkerClusterHidden(item, false);
        shown.push({ x: pt.x, y: pt.y, r: radius });
      });
    }

    function updateMarkerClusters() {
      clearClusterMarkers();
      var compact = isCompactLayout();
      root.classList.toggle('is-compact-map', compact);

      if (!compact) {
        updateDesktopMarkers();
        refreshArcStyles();
        return;
      }

      var zoom = map.getZoom();
      if (zoom >= CLUSTER_MAX_ZOOM) {
        markers.forEach(function (item) { setMarkerClusterHidden(item, false); });
        refreshArcStyles();
        return;
      }

      var width = mapEl.clientWidth;
      var height = mapEl.clientHeight;
      var candidates = [];
      markers.forEach(function (item) {
        var city = item.city;
        if (!city || city.custom) {
          setMarkerClusterHidden(item, false);
          return;
        }
        if (city.origin || city === activeCity) {
          setMarkerClusterHidden(item, false);
          return;
        }
        var pt = map.latLngToContainerPoint([city.lat, city.lng]);
        if (pt.x < -90 || pt.y < -90 || pt.x > width + 90 || pt.y > height + 90) {
          setMarkerClusterHidden(item, true);
          return;
        }
        candidates.push({ entry: item, x: pt.x, y: pt.y });
      });

      candidates.sort(function (a, b) {
        return cityPriority(a.entry.city) - cityPriority(b.entry.city);
      });

      var radius = clusterRadiusForZoom(zoom);
      var groups = [];
      candidates.forEach(function (point) {
        var bestGroup = null;
        var bestDistance = radius;
        for (var g = 0; g < groups.length; g += 1) {
          var group = groups[g];
          var gx = group.sumX / group.count;
          var gy = group.sumY / group.count;
          var distance = Math.hypot(point.x - gx, point.y - gy);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestGroup = group;
          }
        }
        if (!bestGroup) {
          bestGroup = { members: [], sumX: 0, sumY: 0, count: 0 };
          groups.push(bestGroup);
        }
        bestGroup.members.push(point);
        bestGroup.sumX += point.x;
        bestGroup.sumY += point.y;
        bestGroup.count += 1;
      });

      var originPoint = map.latLngToContainerPoint([origin.lat, origin.lng]);
      var originLabelW = labelWidthFor(origin.name) + 30;
      var forbiddenRects = [
        { left: originPoint.x - 21, right: originPoint.x + 21, top: originPoint.y - 21, bottom: originPoint.y + 21 },
        // На компактных экранах подпись Белгорода размещается под маркером
        { left: originPoint.x - originLabelW / 2, right: originPoint.x + originLabelW / 2, top: originPoint.y + 17, bottom: originPoint.y + 54 }
      ];
      // Кластеры не должны прятаться под кнопками масштаба
      var zoomControlEl = root.querySelector('.leaflet-control-zoom');
      if (zoomControlEl) {
        var zoomControlRect = zoomControlEl.getBoundingClientRect();
        var mapBox = mapEl.getBoundingClientRect();
        if (zoomControlRect.width && zoomControlRect.height) {
          forbiddenRects.push({
            left: zoomControlRect.left - mapBox.left - 4,
            right: zoomControlRect.right - mapBox.left + 4,
            top: zoomControlRect.top - mapBox.top - 4,
            bottom: zoomControlRect.bottom - mapBox.top + 4
          });
        }
      }
      if (activeCity && !activeCity.origin) {
        var activePoint = map.latLngToContainerPoint([activeCity.lat, activeCity.lng]);
        forbiddenRects.push({
          left: activePoint.x - 17,
          right: activePoint.x + 17,
          top: activePoint.y - 17,
          bottom: activePoint.y + 17
        });
        // Соседние одиночные маркеры рядом с выбранным пунктом тоже убираем под кластер,
        // чтобы они не перекрывали его маркер
        groups.forEach(function (group) {
          if (group.count !== 1) return;
          var p = group.members[0];
          if (Math.hypot(p.x - activePoint.x, p.y - activePoint.y) < 34) {
            setMarkerClusterHidden(p.entry, true);
            group.hiddenNearActive = true;
          }
        });
        groups = groups.filter(function (group) { return !group.hiddenNearActive; });
      }

      function groupBubbleRect(group) {
        var r = clusterBubbleSize(group.count) / 2;
        var cx = group.sumX / group.count;
        var cy = group.sumY / group.count;
        return { left: cx - r, right: cx + r, top: cy - r, bottom: cy + r };
      }

      function rectsIntersect(a, b, pad) {
        return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
      }

      function isVisibleSingle(group) {
        return group.count === 1 && (zoom >= 3 || isPrimaryCity(group.members[0].entry.city));
      }

      function mergePair(target, source, index) {
        target.members = target.members.concat(source.members);
        target.sumX += source.sumX;
        target.sumY += source.sumY;
        target.count += source.count;
        if (index != null) groups.splice(index, 1);
      }

      function mergeRadius(group) {
        return group.count > 1 ? clusterBubbleSize(group.count) / 2 + 3 : 10;
      }

      function mergeOverlappingGroups() {
        var changed = true;
        while (changed) {
          changed = false;
          for (var i = 0; i < groups.length && !changed; i += 1) {
            var a = groups[i];
            if (!(a.count > 1 || isVisibleSingle(a))) continue;
            var ax = a.sumX / a.count;
            var ay = a.sumY / a.count;
            for (var j = i + 1; j < groups.length; j += 1) {
              var b = groups[j];
              if (!(b.count > 1 || isVisibleSingle(b))) continue;
              var bx = b.sumX / b.count;
              var by = b.sumY / b.count;
              var dist = Math.hypot(ax - bx, ay - by);
              if (dist < mergeRadius(a) + mergeRadius(b) + 2) {
                mergePair(a, b, j);
                changed = true;
                break;
              }
            }
          }
        }
      }

      function keepClustersAwayFromOrigin() {
        groups.forEach(function (group) {
          if (group.count < 2) return;
          var r = clusterBubbleSize(group.count) / 2;
          var cx = group.sumX / group.count;
          var cy = group.sumY / group.count;
          var steps = 0;
          while (steps < 160) {
            var rect = { left: cx - r, right: cx + r, top: cy - r, bottom: cy + r };
            var hit = null;
            for (var f = 0; f < forbiddenRects.length; f += 1) {
              if (rectsIntersect(rect, forbiddenRects[f], 3)) { hit = forbiddenRects[f]; break; }
            }
            if (!hit) break;
            var fx = (hit.left + hit.right) / 2;
            var fy = (hit.top + hit.bottom) / 2;
            var dx = cx - fx;
            var dy = cy - fy;
            var dist = Math.hypot(dx, dy);
            if (dist < 0.5) {
              var dominant = group.members.slice().sort(function (a, b) {
                return cityPriority(a.entry.city) - cityPriority(b.entry.city);
              })[0].entry.city;
              var dp = map.latLngToContainerPoint([dominant.lat, dominant.lng]);
              dx = dp.x - fx;
              dy = dp.y - fy;
              dist = Math.hypot(dx, dy);
              if (dist < 0.5) { dx = 0; dy = -1; dist = 1; }
            }
            cx += (dx / dist) * 1.5;
            cy += (dy / dist) * 1.5;
            steps += 1;
          }
          // Не даём кластеру выйти за пределы карты
          cx = Math.max(r + 4, Math.min(width - r - 4, cx));
          cy = Math.max(r + 4, Math.min(height - r - 4, cy));
          group.sumX = cx * group.count;
          group.sumY = cy * group.count;
        });
      }

      function hasAnyOverlap() {
        var clusterRects = groups.filter(function (g) { return g.count > 1; }).map(groupBubbleRect);
        var singles = groups.filter(isVisibleSingle).map(function (g) {
          var p = g.members[0];
          return { left: p.x - 9, right: p.x + 9, top: p.y - 9, bottom: p.y + 9 };
        });
        for (var i = 0; i < clusterRects.length; i += 1) {
          for (var j = i + 1; j < clusterRects.length; j += 1) {
            if (rectsIntersect(clusterRects[i], clusterRects[j], 2)) return true;
          }
          for (var k = 0; k < singles.length; k += 1) {
            if (rectsIntersect(clusterRects[i], singles[k], 2)) return true;
          }
          if (forbiddenRects.some(function (fr) { return rectsIntersect(clusterRects[i], fr, 1); })) return true;
        }
        return false;
      }

      for (var pass = 0; pass < 10; pass += 1) {
        mergeOverlappingGroups();
        keepClustersAwayFromOrigin();
        mergeOverlappingGroups();
        if (!hasAnyOverlap()) break;
      }
      mergeOverlappingGroups();

      groups.forEach(function (group) {
        if (group.members.length === 1) {
          var entry = group.members[0].entry;
          var pt = group.members[0];
          var nearOrigin = Math.hypot(pt.x - originPoint.x, pt.y - originPoint.y) < 34;
          var visible = !nearOrigin && isVisibleSingle(group);
          setMarkerClusterHidden(entry, !visible);
        } else {
          group.members.forEach(function (member) {
            setMarkerClusterHidden(member.entry, true);
          });
          createClusterMarker(group);
        }
      });
      refreshArcStyles();
    }

    // ---------- Состояния декоративных дуг ----------

    function applyArcState(line, state, styles) {
      if (!line) return;
      var palette = styles || ARC_STYLES;
      line.setStyle(palette[state] || palette.base);
    }

    function arcStylesForZoom() {
      if (areTilesActive()) return TILE_ARC_STYLES;
      return map.getZoom() >= 2.5 ? MID_ARC_STYLES : ARC_STYLES;
    }

    function isArcCityVisible(city) {
      if (!city || !city._marker) return false;
      var el = city._marker.getElement();
      return Boolean(el && !el.classList.contains('is-cluster-hidden'));
    }

    function refreshArcStyles() {
      var styles = arcStylesForZoom();
      var selected = activeCity && !activeCity.origin ? activeCity : null;
      routes.forEach(function (item) {
        var line = item.line;
        if (!line) return;
        var pathEl = line._path;
        var visible = isArcCityVisible(item.city);
        // Дуги показываем только к видимым маркерам: это уменьшает визуальный шум
        // и сохраняет понятную связь каждого раскрытого направления с Белгородом.
        if (pathEl) pathEl.style.display = visible ? '' : 'none';
        if (!visible) {
          line.setStyle({ opacity: 0 });
          return;
        }
        var state = 'base';
        if (selected) {
          if (item.city === selected) state = 'selected';
          else if (item.city === hoverCity && item.city !== selected) state = 'dimHover';
          else state = 'dim';
        } else if (item.city === hoverCity) {
          state = 'hover';
        }
        applyArcState(line, state, styles);
      });
    }

    // ---------- Маркер населённого пункта, выбранного через поиск ----------

    function removeCustomMarker() {
      if (!customMarkerEntry) return;
      var entry = customMarkerEntry;
      customMarkerEntry = null;
      map.removeLayer(entry.marker);
      markers = markers.filter(function (item) { return item !== entry; });
    }

    function addCustomMarker(city) {
      removeCustomMarker();
      var icon = L.divIcon({
        className: 'route-marker-wrap route-marker-wrap--custom',
        html: markerHtml(city, false),
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });
      var marker = L.marker([city.lat, city.lng], {
        icon: icon,
        keyboard: true,
        title: city.name + ' — ' + city.region,
        alt: city.name + ' — ' + city.region,
        riseOnHover: true,
        zIndexOffset: 3000
      }).addTo(map);
      var el = marker.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', city.name + ' — ' + city.region + '. Выбранный населённый пункт');
      }
      marker.on('click', function (event) {
        if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
        selectCity(city);
      });
      city._marker = marker;
      city._line = null;
      customMarkerEntry = { city: city, marker: marker, line: null };
      markers.push(customMarkerEntry);
    }

    // ---------- Подписи: города + русские географические названия ----------

    function labelWidthFor(name) {
      return Math.min(180, Math.max(40, name.length * 7.4 + 20));
    }

    function rectsOverlap(a, b, pad) {
      return !(a.right + pad < b.left || a.left - pad > b.right || a.bottom + pad < b.top || a.top - pad > b.bottom);
    }

    function geoMinZoom(label) {
      if (label.kind === 'country') {
        if (label.iso === 'RUS') return 1.2;
        return Math.max(2, Math.min(5, Number(label.minZoom) || 2));
      }
      if (label.kind === 'ocean') return 1.5;
      return Number(label.minZoom) || 3;
    }

    function geoPriority(label) {
      if (label.iso === 'RUS') return 0;
      if (label.kind === 'region') return 1;
      if (label.kind === 'ocean') return 2;
      if (label.kind === 'sea') return 3;
      if (label.kind === 'lake') return 4;
      return 10 + (Number(label.rank) || 5);
    }

    function cityPriority(city) {
      if (city === activeCity) return -100;
      if (city.origin) return -90;
      if (city.custom) return -80;
      var rank = CITY_SIGNIFICANCE[city.name];
      if (rank != null) return -70 + rank / 1000;
      if (city.major) return -40 + cities.indexOf(city) / 1000;
      return 100 + cities.indexOf(city);
    }

    function updateLabels() {
      var zoom = map.getZoom();
      var size = map.getSize();
      var bounds = map.getBounds();
      var compact = isCompactLayout();
      var tilesActive = areTilesActive();
      var placedLabels = [];
      var markerDots = [];
      var visibleMarkerBlocks = [];

      // Кнопки масштаба не должны перекрывать подписи
      var controlBlock = null;
      var zoomControl = root.querySelector('.leaflet-control-zoom');
      if (zoomControl) {
        var controlRect = zoomControl.getBoundingClientRect();
        var mapRect = mapEl.getBoundingClientRect();
        if (controlRect.width && controlRect.height) {
          controlBlock = {
            left: controlRect.left - mapRect.left - 4,
            right: controlRect.right - mapRect.left + 4,
            top: controlRect.top - mapRect.top - 4,
            bottom: controlRect.bottom - mapRect.top + 4
          };
        }
      }

      activeClusters.forEach(function (cluster) {
        if (cluster.element) cluster.element.classList.remove('is-label-visible', 'is-label-left', 'is-label-right', 'is-label-below', 'is-label-side-right', 'is-label-side-left');
      });

      var visibleCityCandidates = markers.filter(function (item) {
        var city = item.city;
        if (!city) return false;
        var el = city._marker && city._marker.getElement();
        if (!el) return false;
        if (el.classList.contains('is-cluster-hidden')) return false;
        return true;
      }).map(function (item) { return item.city; });

      // Габариты видимых маркеров и кластеров — для коллизий подписей и геоподписей
      visibleCityCandidates.forEach(function (city) {
        var latlng = city._marker.getLatLng();
        if (!bounds.contains(latlng)) return;
        var pt = map.latLngToContainerPoint(latlng);
        var half = compact ? (city.origin ? 17 : 9) : (city.origin ? 11 : 7);
        markerDots.push({ left: pt.x - (compact ? 8 : 6), right: pt.x + (compact ? 8 : 6), top: pt.y - (compact ? 8 : 6), bottom: pt.y + (compact ? 8 : 6) });
        visibleMarkerBlocks.push({ left: pt.x - half, right: pt.x + half, top: pt.y - half, bottom: pt.y + half, owner: city });
      });
      activeClusters.forEach(function (cluster) {
        var pt = map.latLngToContainerPoint(cluster.latlng);
        var bubbleHalf = clusterBubbleSize(cluster.members.length) / 2;
        markerDots.push({ left: pt.x - bubbleHalf - 1, right: pt.x + bubbleHalf + 1, top: pt.y - bubbleHalf - 1, bottom: pt.y + bubbleHalf + 1 });
        if (compact) visibleMarkerBlocks.push({ left: pt.x - bubbleHalf - 3, right: pt.x + bubbleHalf + 3, top: pt.y - bubbleHalf - 3, bottom: pt.y + bubbleHalf + 3, owner: cluster });
      });

      function collidesWithVisibleMarker(rect, owner, pad) {
        for (var i = 0; i < visibleMarkerBlocks.length; i += 1) {
          var block = visibleMarkerBlocks[i];
          if (block.owner === owner) continue;
          if (rectsOverlap(rect, block, pad)) return true;
        }
        return false;
      }

      // Кандидаты на подпись: видимые города и кластеры (у кластера — главный город + количество)
      var labelCandidates = visibleCityCandidates.map(function (city) {
        return { kind: 'city', city: city, priority: cityPriority(city) };
      });
      if (compact && !tilesActive) {
        activeClusters.forEach(function (cluster) {
          if (!cluster.labelText || !cluster.element) return;
          labelCandidates.push({ kind: 'cluster', cluster: cluster, priority: cluster.priority });
        });
      }
      labelCandidates.sort(function (a, b) { return a.priority - b.priority; });

      labelCandidates.forEach(function (candidate) {
        if (candidate.kind === 'cluster') {
          var cluster = candidate.cluster;
          var clusterEl = cluster.element;
          if (!clusterEl) return;
          var clusterLabel = clusterEl.querySelector('.route-cluster__label');
          if (!clusterLabel) return;
          var clusterLatLng = cluster.latlng;
          var clusterInBounds = bounds.contains(clusterLatLng);
          var clusterPt = map.latLngToContainerPoint(clusterLatLng);
          var clusterWidth = clusterLabel.offsetWidth || labelWidthFor(cluster.labelText);
          var clusterHeight = clusterLabel.offsetHeight || 25;
          var clusterHalf = 22;

          function buildClusterRect(below, extra, forceAlign) {
            var gap = 4 + extra;
            var top = below ? clusterPt.y + clusterHalf + gap : clusterPt.y - clusterHalf - gap - clusterHeight;
            var rect = { left: clusterPt.x - clusterWidth / 2, right: clusterPt.x + clusterWidth / 2, top: top, bottom: top + clusterHeight };
            var align = forceAlign || '';
            if (align === 'left') {
              rect.left = clusterPt.x - clusterHalf;
              rect.right = rect.left + clusterWidth;
            } else if (align === 'right') {
              rect.right = clusterPt.x + clusterHalf;
              rect.left = rect.right - clusterWidth;
            } else if (clusterInBounds && rect.left < 4) {
              rect.left = clusterPt.x - clusterHalf;
              rect.right = rect.left + clusterWidth;
              align = 'left';
            } else if (clusterInBounds && rect.right > size.x - 4) {
              rect.right = clusterPt.x + clusterHalf;
              rect.left = rect.right - clusterWidth;
              align = 'right';
            }
            return { rect: rect, align: align };
          }

          function clusterRectFits(rect, markerPad) {
            var fits = clusterInBounds && rect.left >= -2 && rect.right <= size.x + 2 && rect.top >= -4 && rect.bottom <= size.y + 4;
            if (!fits) return false;
            if (controlBlock && rectsOverlap(rect, controlBlock, 0)) return false;
            if (placedLabels.some(function (r) { return rectsOverlap(rect, r, 4); })) return false;
            if (collidesWithVisibleMarker(rect, cluster, markerPad)) return false;
            return true;
          }

          function buildClusterSideRect(side) {
            var rect;
            // Геометрия совпадает с CSS: подпись стоит сбоку от бейджа кластера с зазором 3 px
            if (side === 'right') {
              rect = { left: clusterPt.x + clusterHalf + 2, right: clusterPt.x + clusterHalf + 2 + clusterWidth, top: clusterPt.y - clusterHeight / 2, bottom: clusterPt.y + clusterHeight / 2 };
            } else {
              rect = { right: clusterPt.x - clusterHalf - 2, left: clusterPt.x - clusterHalf - 2 - clusterWidth, top: clusterPt.y - clusterHeight / 2, bottom: clusterPt.y + clusterHeight / 2 };
            }
            return rect;
          }

          var showClusterLabel = false;
          var clusterBelow = false;
          var clusterAlign = '';
          var clusterSide = '';
          var clusterRect = null;
          if (!tilesActive && clusterInBounds) {
            var placements = [
              { below: false, align: '' },
              { below: true, align: '' },
              { below: false, align: 'left' },
              { below: false, align: 'right' },
              { below: true, align: 'left' },
              { below: true, align: 'right' }
            ];
            for (var pl = 0; pl < placements.length; pl += 1) {
              var option = placements[pl];
              var candidate = buildClusterRect(option.below, 0, option.align);
              if (clusterRectFits(candidate.rect, 3)) {
                showClusterLabel = true;
                clusterBelow = option.below;
                clusterRect = candidate.rect;
                clusterAlign = candidate.align;
                break;
              }
            }
            if (!showClusterLabel) {
              var sides = ['right', 'left'];
              for (var s = 0; s < sides.length; s += 1) {
                var sideRect = buildClusterSideRect(sides[s]);
                if (clusterRectFits(sideRect, 1)) {
                  showClusterLabel = true;
                  clusterSide = sides[s];
                  clusterRect = sideRect;
                  break;
                }
              }
            }
          }
          if (showClusterLabel) placedLabels.push(clusterRect);
          clusterEl.classList.toggle('is-label-visible', showClusterLabel);
          clusterEl.classList.toggle('is-label-left', showClusterLabel && clusterAlign === 'left');
          clusterEl.classList.toggle('is-label-right', showClusterLabel && clusterAlign === 'right');
          clusterEl.classList.toggle('is-label-below', showClusterLabel && clusterBelow);
          clusterEl.classList.toggle('is-label-side-right', showClusterLabel && clusterSide === 'right');
          clusterEl.classList.toggle('is-label-side-left', showClusterLabel && clusterSide === 'left');
          return;
        }

        var city = candidate.city;
        var el = city._marker.getElement();
        if (!el) return;
        var label = el.querySelector('.route-marker__label');
        if (!label) return;

        var latlng = city._marker.getLatLng();
        var inBounds = bounds.contains(latlng);
        var pt = map.latLngToContainerPoint(latlng);
        var width = label.offsetWidth || labelWidthFor(city.name);
        var iconHalf = city.origin ? 19 : 14;
        var isActive = city === activeCity;
        var labelHeight = label.offsetHeight || (city.origin ? 32 : 27);
        var allowed = false;
        if (isActive) allowed = inBounds;
        else if (tilesActive) allowed = Boolean(city.origin);
        else if (compact) allowed = Boolean(city.origin) || (isPrimaryCity(city) ? zoom >= 1.25 : zoom >= 3);
        else if (city.origin) allowed = true;
        else if (city.major) allowed = zoom >= MAJOR_LABELS_MIN_ZOOM;
        else if (isPrimaryCity(city)) allowed = zoom >= PRIMARY_LABELS_MIN_ZOOM;
        else allowed = zoom >= ALL_LABELS_MIN_ZOOM;

        // Геометрия совпадает с CSS: подпись над маркером или под ним, с выравниванием
        // по центру / левому / правому краю относительно маркера.
        function buildCityRect(below, align, side) {
          var rect;
          if (side === 'right' || side === 'left') {
            var centerTop = pt.y - labelHeight / 2;
            if (side === 'right') {
              rect = { left: pt.x + iconHalf + 2, right: pt.x + iconHalf + 2 + width, top: centerTop, bottom: centerTop + labelHeight };
            } else {
              rect = { right: pt.x - iconHalf - 2, left: pt.x - iconHalf - 2 - width, top: centerTop, bottom: centerTop + labelHeight };
            }
            return rect;
          }
          if (below) {
            var top = pt.y + iconHalf + 2;
            rect = { left: pt.x - width / 2, right: pt.x + width / 2, top: top, bottom: top + labelHeight };
          } else {
            var bottom = pt.y - (city.origin ? 21 : 13);
            rect = { left: pt.x - width / 2, right: pt.x + width / 2, top: bottom - labelHeight, bottom: bottom };
          }
          if (align === 'left') {
            rect.left = pt.x - iconHalf;
            rect.right = rect.left + width;
          } else if (align === 'right') {
            rect.right = pt.x + iconHalf;
            rect.left = rect.right - width;
          }
          return rect;
        }

        var basePlacement = compact && city.origin
          ? [
            { below: true, align: '' }, { below: true, align: 'left' }, { below: true, align: 'right' },
            { below: false, align: '' }, { below: false, align: 'left' }, { below: false, align: 'right' }
          ]
          : [
            { below: false, align: '' }, { below: true, align: '' },
            { below: false, align: 'left' }, { below: false, align: 'right' },
            { below: true, align: 'left' }, { below: true, align: 'right' }
          ];
        var cityPlacements = city.origin
          ? basePlacement.concat([{ side: 'right' }, { side: 'left' }])
          : basePlacement;

        var show = false;
        var chosenBelow = false;
        var chosenAlign = '';
        var chosenSide = '';
        var chosenRect = null;
        var allowMarkerOverlap = false;
        for (var cp = 0; cp < cityPlacements.length; cp += 1) {
          var placement = cityPlacements[cp];
          var candidateRect = buildCityRect(placement.below, placement.align, placement.side);
          var fits = inBounds && candidateRect.left >= -2 && candidateRect.right <= size.x + 2 && candidateRect.top >= -4 && candidateRect.bottom <= size.y + 4;
          if (isActive) {
            // Выбранный город показываем всегда, когда он в пределах карты; подпись выбирает удобную сторону
            if (fits || (!chosenRect && inBounds)) {
              chosenRect = candidateRect;
              chosenBelow = Boolean(placement.below);
              chosenAlign = placement.align || '';
              chosenSide = placement.side || '';
              if (fits) break;
            }
            continue;
          }
          if (!allowed || !fits) continue;
          if (controlBlock && rectsOverlap(candidateRect, controlBlock, 0)) continue;
          if (placedLabels.some(function (r) { return rectsOverlap(candidateRect, r, compact ? 5 : 6); })) continue;
          if (!allowMarkerOverlap && collidesWithVisibleMarker(candidateRect, city, 3)) continue;
          chosenRect = candidateRect;
          chosenBelow = Boolean(placement.below);
          chosenAlign = placement.align || '';
          chosenSide = placement.side || '';
          break;
        }
        // Белгород — главная подпись карты: если все места заняты соседними точками,
        // ставим её в первое подходящее место без проверки пересечения с маркерами.
        if (!chosenRect && city.origin && !isActive && allowed && inBounds) {
          for (var co = 0; co < cityPlacements.length && !chosenRect; co += 1) {
            var originPlacement = cityPlacements[co];
            var originRect = buildCityRect(originPlacement.below, originPlacement.align, originPlacement.side);
            var originFits = originRect.left >= -2 && originRect.right <= size.x + 2 && originRect.top >= -4 && originRect.bottom <= size.y + 4;
            if (!originFits) continue;
            if (controlBlock && rectsOverlap(originRect, controlBlock, 0)) continue;
            if (placedLabels.some(function (r) { return rectsOverlap(originRect, r, compact ? 5 : 6); })) continue;
            chosenRect = originRect;
            chosenBelow = Boolean(originPlacement.below);
            chosenAlign = originPlacement.align || '';
            chosenSide = originPlacement.side || '';
          }
        }
        show = Boolean(chosenRect) && (isActive ? inBounds : allowed);
        if (show) placedLabels.push(chosenRect);
        el.classList.toggle('is-label-visible', show);
        el.classList.toggle('is-label-left', show && chosenAlign === 'left');
        el.classList.toggle('is-label-right', show && chosenAlign === 'right');
        el.classList.toggle('is-label-below', show && chosenBelow);
        el.classList.toggle('is-label-side-right', show && chosenSide === 'right');
        el.classList.toggle('is-label-side-left', show && chosenSide === 'left');
      });

      // 2. Русские географические подписи (страны, моря, регионы, озёра)
      if (tilesActive) {
        geoLabels.forEach(function (item) {
          var geoEl = item.marker.getElement();
          if (geoEl) geoEl.classList.remove('is-visible');
        });
        return;
      }
      var blocked = placedLabels.concat(markerDots);
      if (controlBlock) blocked.push(controlBlock);
      geoLabels.slice().sort(function (a, b) {
        return geoPriority(a.label) - geoPriority(b.label);
      }).forEach(function (item) {
        var el = item.marker.getElement();
        if (!el) return;
        var labelEl = el.querySelector('.geo-label');
        var show = false;

        if (labelEl && zoom >= geoMinZoom(item.label)) {
          var latlng = item.marker.getLatLng();
          if (bounds.contains(latlng)) {
            var pt = map.latLngToContainerPoint(latlng);
            var w = labelEl.offsetWidth || (item.label.name.length * 7.2 + 10);
            var h = labelEl.offsetHeight || 16;
            var rect = { left: pt.x - w / 2, right: pt.x + w / 2, top: pt.y - h / 2, bottom: pt.y + h / 2 };
            var fits = rect.left >= 2 && rect.right <= size.x - 2 && rect.top >= 2 && rect.bottom <= size.y - 2;
            if (fits && !blocked.some(function (r) { return rectsOverlap(rect, r, 5); })) {
              show = true;
              blocked.push(rect);
            }
          }
        }
        el.classList.toggle('is-visible', show);
      });
    }

    // ---------- Панель города и выбор направления ----------

    function hidePanel() {
      if (panel) panel.hidden = true;
    }

    function getBaseZIndex(city) {
      return city.origin ? 1000 : (city.major ? 200 : 0);
    }

    function showPanel(city) {
      if (!panel) return;
      var isOrigin = Boolean(city.origin);
      if (panelTitle) panelTitle.textContent = city.name;
      if (panelRegion) panelRegion.textContent = city.region;
      if (panelText) {
        if (isOrigin) {
          panelText.textContent = 'Белгород — главная точка отправления. Организуем поездки по городу, области и междугородним направлениям по всей России. Уточнить возможность поездки можно у нашего менеджера.';
        } else if (city.custom) {
          panelText.textContent = 'Направление из Белгорода: ' + city.name + '. Уточнить возможность поездки можно у нашего менеджера.';
        } else {
          panelText.textContent = 'Поездки из Белгорода ' + city.to + '. Уточнить возможность поездки можно у нашего менеджера.';
        }
      }

      formLinks.forEach(function (link) {
        link.setAttribute('href', '#lead-form');
        link.setAttribute('data-route-city', city.name);
        link.setAttribute('data-route-to', isOrigin ? '' : (city.custom ? city.name : city.to));
        link.setAttribute('data-route-origin', isOrigin ? '1' : '0');
      });

      if (waLink) {
        var message;
        if (isOrigin) {
          message = 'Здравствуйте! Хочу уточнить возможность поездки из Белгорода.';
        } else if (city.custom) {
          message = 'Здравствуйте! Интересует поездка из Белгорода: ' + city.name + '. Подскажите, пожалуйста, возможность и стоимость.';
        } else {
          message = 'Здравствуйте! Интересует поездка из Белгорода ' + city.to + '. Подскажите, пожалуйста, возможность и стоимость.';
        }
        waLink.setAttribute('href', buildWhatsAppUrl(message));
      }

      panel.hidden = false;
    }

    function clearSelection() {
      removeCustomMarker();
      activeCity = null;
      activeTrigger = null;
      hoverCity = null;
      markers.forEach(function (item) {
        var el = item.marker.getElement();
        if (el) el.classList.remove('is-active');
        item.marker.setZIndexOffset(getBaseZIndex(item.city));
      });
      root.classList.remove('is-selected');
      hidePanel();
      // Сбрасываем выбранный город в кнопках заказа, чтобы после возврата к обзору
      // они не подставляли в форму устаревшее направление.
      formLinks.forEach(function (link) {
        link.setAttribute('data-route-city', '');
        link.setAttribute('data-route-to', '');
        link.setAttribute('data-route-origin', '0');
      });
      updateMarkerClusters();
      updateLabels();
    }

    // Центрируем выбранный город. На десктопе панель города открывается слева внизу,
    // поэтому точка центрируется в свободной области справа от неё и не прячется под панелью.
    function focusCityOnMap(city, animate) {
      if (!city) return;
      userAdjustedView = true;
      var targetZoom = Math.min(MAP_MAX_ZOOM, city.origin ? Math.max(map.getZoom(), 6.5) : Math.max(map.getZoom(), 6));
      var size = map.getSize();
      var shiftX = 0;
      if (panel && !panel.hidden && mapEl.clientWidth >= 768) {
        var panelRect = panel.getBoundingClientRect();
        var mapRect = mapEl.getBoundingClientRect();
        if (panelRect.width && mapRect.width) {
          var freeLeft = panelRect.right - mapRect.left + 16;
          var freeRight = mapRect.width;
          if (freeRight - freeLeft >= 220) shiftX = (freeLeft + freeRight) / 2 - mapRect.width / 2;
        }
      }
      var point = map.project(L.latLng(city.lat, city.lng), targetZoom);
      var targetLatLng = map.unproject(point.add(L.point(-shiftX, 0)), targetZoom);
      if (animate && !prefersReducedMotion()) {
        map.flyTo(targetLatLng, targetZoom, { duration: 0.75, easeLinearity: 0.25 });
      } else {
        map.setView(targetLatLng, targetZoom, { animate: false });
      }
    }

    function selectCity(city) {
      if (!city) return;

      // При выборе города на карте прячем открытые результаты поиска
      if (!city.custom && searchResults && !searchResults.hidden) {
        hideSearchResults();
        if (searchStatus && !searchStatus.classList.contains('is-error')) setSearchStatus('idle', '');
      }

      if (activeCity === city) {
        showPanel(city);
        focusCityOnMap(city, true);
        return;
      }

      // Населенный пункт из поиска получает собственный маркер на карте;
      // при выборе города из списка административных центров его убираем.
      if (city.custom) {
        addCustomMarker(city);
      } else {
        removeCustomMarker();
      }
      activeCity = city;
      hoverCity = null;
      activeTrigger = city._marker.getElement();
      updateMarkerClusters();

      markers.forEach(function (item) {
        var el = item.marker.getElement();
        if (el) el.classList.remove('is-active');
        if (item.city === city) {
          if (el) el.classList.add('is-active');
          item.marker.setZIndexOffset(3000);
        } else {
          item.marker.setZIndexOffset(getBaseZIndex(item.city));
        }
      });

      root.classList.add('is-selected');
      showPanel(city);
      updateLabels();
      refreshArcStyles();
      focusCityOnMap(city, true);

      // На смартфонах подсказка находится под картой — прокручиваем к ней,
      // если она оказалась за пределами экрана.
      if (panel && window.innerWidth <= 767) {
        window.setTimeout(function () {
          if (panel.hidden) return;
          try {
            panel.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
          } catch (error) { /* старые браузеры */ }
        }, 80);
      }
    }

    // ---------- Поиск населённых пунктов ----------

    function updateSearchClear() {
      var hasValue = Boolean(searchInput && normalizeSearchQuery(searchInput.value));
      if (searchClear) searchClear.hidden = !hasValue;
      if (searchInput && searchInput.closest) {
        var field = searchInput.closest('.route-search__field');
        if (field) field.classList.toggle('has-value', hasValue);
      }
    }

    function setSearchLoading(isLoading) {
      if (searchSpinner) searchSpinner.hidden = !isLoading;
      if (searchInput) searchInput.setAttribute('aria-busy', isLoading ? 'true' : 'false');
      if (searchBox) searchBox.classList.toggle('is-loading', Boolean(isLoading));
    }

    function setSearchStatus(kind, text) {
      if (!searchStatus) return;
      searchStatus.hidden = !text;
      searchStatus.textContent = text || '';
      searchStatus.classList.toggle('is-error', kind === 'error');
      // Когда открыт список результатов, статус остаётся только для screen reader
      // и не увеличивает высоту верхней панели и не перекрывает выпадающий список.
      searchStatus.classList.toggle('is-results', kind === 'results');
    }

    function hideSearchResults() {
      searchPlaces = [];
      searchActiveIndex = -1;
      if (searchResults) {
        searchResults.hidden = true;
        if (searchResults.replaceChildren) searchResults.replaceChildren();
        else searchResults.innerHTML = '';
      }
      if (searchInput) {
        searchInput.setAttribute('aria-expanded', 'false');
        searchInput.removeAttribute('aria-activedescendant');
      }
    }

    function setSearchActive(index) {
      if (!searchPlaces.length) {
        searchActiveIndex = -1;
        return;
      }
      if (index < 0) searchActiveIndex = searchPlaces.length - 1;
      else if (index >= searchPlaces.length) searchActiveIndex = 0;
      else searchActiveIndex = index;
      if (!searchResults) return;
      var options = searchResults.querySelectorAll('.route-search__option');
      Array.prototype.forEach.call(options, function (option, idx) {
        var active = idx === searchActiveIndex;
        option.classList.toggle('is-active', active);
        option.setAttribute('aria-selected', active ? 'true' : 'false');
        if (active) {
          if (searchInput) searchInput.setAttribute('aria-activedescendant', option.id);
          if (typeof option.scrollIntoView === 'function') {
            try { option.scrollIntoView({ block: 'nearest' }); } catch (error) { /* ignore */ }
          }
        }
      });
    }

    function abortSearchRequest() {
      searchRequestSeq += 1;
      if (searchAbort) {
        try { searchAbort.abort(); } catch (error) { /* ignore */ }
        searchAbort = null;
      }
    }

    function showSearchResults(query, items) {
      hideSearchResults();
      if (!searchResults) return;
      searchPlaces = items;
      if (!items.length) {
        setSearchStatus('empty', 'По запросу «' + query + '» ничего не найдено. Попробуйте изменить название или проверить написание.');
        return;
      }
      items.forEach(function (place, index) {
        var option = document.createElement('button');
        option.type = 'button';
        option.className = 'route-search__option';
        option.id = 'route-search-option-' + index;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.setAttribute('tabindex', '-1');
        option.setAttribute('data-search-index', String(index));
        option.innerHTML = '<span class="route-search__option-pin" aria-hidden="true"><svg class="icon" focusable="false"><use href="#i-pin"></use></svg></span>' +
          '<span class="route-search__option-text"><strong class="route-search__option-name">' + escapeHtml(place.name) + '</strong><span class="route-search__option-region">' + escapeHtml(place.regionLine) + '</span></span>' +
          '<span class="route-search__option-type">' + escapeHtml(place.typeLabel) + '</span>';
        option.addEventListener('click', function () { chooseSearchPlace(place); });
        searchResults.appendChild(option);
      });
      searchResults.hidden = false;
      if (searchInput) searchInput.setAttribute('aria-expanded', 'true');
      setSearchStatus('results', items.length > 1
        ? 'Найдено несколько населённых пунктов — выберите подходящий.'
        : 'Найден 1 населённый пункт — нажмите, чтобы выбрать его на карте.');
    }

    function chooseSearchPlace(place) {
      if (!place) return;
      window.clearTimeout(searchTimer);
      searchTimer = null;
      abortSearchRequest();
      setSearchLoading(false);
      hideSearchResults();
      setSearchStatus('idle', '');
      if (searchInput) searchInput.value = place.name;
      updateSearchClear();

      // Если найденный населённый пункт совпадает с одним из направлений (в том числе
      // с Белгородом), выбираем существующий маркер, чтобы не создавать дубликат на карте.
      var normalizedName = normalizeMatchText(place.name);
      for (var ci = 0; ci < cities.length; ci += 1) {
        var candidate = cities[ci];
        if (normalizeMatchText(candidate.name) === normalizedName &&
            Math.abs(candidate.lat - place.lat) < 0.6 &&
            Math.abs(candidate.lng - place.lng) < 0.6) {
          selectCity(candidate);
          return;
        }
      }

      selectCity({
        name: place.name,
        to: place.name,
        region: place.regionLine,
        lat: place.lat,
        lng: place.lng,
        origin: false,
        major: false,
        custom: true
      });
    }

    function runSearch(query, queryKey) {
      var seq = searchRequestSeq;
      lastGeocodeAt = Date.now();
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      searchAbort = controller;
      var timeoutId = window.setTimeout(function () {
        if (controller) {
          try { controller.abort(); } catch (error) { /* ignore */ }
        }
      }, GEOCODER.timeoutMs);

      setSearchLoading(true);
      setSearchStatus('hint', 'Ищем населённые пункты…');

      fetchGeocode(query, controller ? controller.signal : undefined)
        .then(function (items) {
          window.clearTimeout(timeoutId);
          if (seq !== searchRequestSeq) return;
          searchAbort = null;
          writeGeocodeCache(queryKey, items);
          setSearchLoading(false);
          if (searchInput && cacheKeyForQuery(searchInput.value) === queryKey) {
            showSearchResults(query, items);
          }
        })
        .catch(function () {
          window.clearTimeout(timeoutId);
          if (seq !== searchRequestSeq) return;
          searchAbort = null;
          setSearchLoading(false);
          hideSearchResults();
          setSearchStatus('error', 'Не удалось выполнить поиск населённых пунктов. Проверьте подключение к интернету и попробуйте ещё раз.');
        });
    }

    function scheduleSearch(immediate) {
      if (!searchInput) return;
      var query = normalizeSearchQuery(searchInput.value);
      updateSearchClear();
      window.clearTimeout(searchTimer);
      searchTimer = null;
      abortSearchRequest();
      setSearchLoading(false);

      if (!query) {
        hideSearchResults();
        setSearchStatus('idle', '');
        return;
      }

      if (query.length < GEOCODER.minQueryLength) {
        hideSearchResults();
        setSearchStatus('hint', 'Введите минимум ' + GEOCODER.minQueryLength + ' символа названия — например, «Орёл» или «Губкин».');
        return;
      }

      var queryKey = cacheKeyForQuery(query);
      var cached = readGeocodeCache(queryKey);
      if (cached) {
        hideSearchResults();
        showSearchResults(query, cached);
        return;
      }

      hideSearchResults();
      setSearchLoading(true);
      setSearchStatus('hint', 'Ищем населённые пункты…');

      var delay = immediate ? 0 : GEOCODER.debounceMs;
      var wait = Math.max(delay, lastGeocodeAt + GEOCODER.minIntervalMs - Date.now());

      searchTimer = window.setTimeout(function () {
        searchTimer = null;
        if (!searchInput || cacheKeyForQuery(searchInput.value) !== queryKey) return;
        var fresh = readGeocodeCache(queryKey);
        if (fresh) {
          setSearchLoading(false);
          showSearchResults(query, fresh);
          return;
        }
        runSearch(query, queryKey);
      }, Math.max(0, wait));
    }

    function clearSearchInput() {
      window.clearTimeout(searchTimer);
      searchTimer = null;
      abortSearchRequest();
      setSearchLoading(false);
      hideSearchResults();
      setSearchStatus('idle', '');
      if (searchInput) searchInput.value = '';
      updateSearchClear();
    }

    function initSearch() {
      if (!searchBox || !searchInput || !searchResults) return;

      searchInput.addEventListener('input', function () {
        if (searchComposing) return;
        scheduleSearch(false);
      });

      searchInput.addEventListener('compositionstart', function () { searchComposing = true; });
      searchInput.addEventListener('compositionend', function () {
        searchComposing = false;
        scheduleSearch(false);
      });

      searchInput.addEventListener('keydown', function (event) {
        if (event.isComposing || searchComposing) return;
        if (event.key === 'ArrowDown') {
          if (searchPlaces.length) {
            event.preventDefault();
            setSearchActive(searchActiveIndex + 1);
          }
        } else if (event.key === 'ArrowUp') {
          if (searchPlaces.length) {
            event.preventDefault();
            setSearchActive(searchActiveIndex - 1);
          }
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (searchPlaces.length) {
            if (searchActiveIndex >= 0) {
              chooseSearchPlace(searchPlaces[searchActiveIndex]);
            } else if (searchPlaces.length === 1) {
              chooseSearchPlace(searchPlaces[0]);
            } else {
              setSearchActive(0);
            }
          } else {
            scheduleSearch(true);
          }
        } else if (event.key === 'Escape') {
          if (searchPlaces.length || (searchResults && !searchResults.hidden)) {
            event.preventDefault();
            event.stopPropagation();
            hideSearchResults();
            setSearchStatus('idle', '');
          } else if (searchInput.value) {
            event.preventDefault();
            event.stopPropagation();
            clearSearchInput();
          }
        }
      });

      if (searchSubmit) {
        searchSubmit.addEventListener('click', function () {
          scheduleSearch(true);
          searchInput.focus();
        });
      }

      if (searchClear) {
        searchClear.addEventListener('click', function () {
          var wasCustom = Boolean(activeCity && activeCity.custom);
          clearSearchInput();
          if (wasCustom) {
            clearSelection();
            fitRussia(true);
          }
          searchInput.focus();
        });
      }

      // Клик вне поиска закрывает выпадающий список результатов
      document.addEventListener('click', function (event) {
        if (!searchBox.contains(event.target) && searchResults && !searchResults.hidden) {
          hideSearchResults();
          if (searchStatus && !searchStatus.classList.contains('is-error')) setSearchStatus('idle', '');
        }
      });
    }

    initSearch();

    // ---------- Кнопки управления ----------

    function markerBounds() {
      return L.latLngBounds(cities.map(function (c) { return [c.lat, c.lng]; }));
    }

    function fitPadding() {
      var narrow = mapEl.clientWidth < 640;
      return {
        paddingTopLeft: [narrow ? 10 : 46, narrow ? 12 : 30],
        paddingBottomRight: [narrow ? 10 : 46, narrow ? 12 : 30]
      };
    }

    // Пользователь сам приблизил/сдвинул карту (колесо, кнопки +/−, перетаскивание,
    // щипок, двойной клик, клавиатура) или выбрал город — в этом случае при изменении
    // размера/масштаба страницы НЕ сбрасываем его вид на обзор «вся Россия».
    // Сбрасывается флаг только в fitRussia() («Показать всю Россию» / начальный вид).
    var userAdjustedView = false;

    map.on('dragstart', function () { userAdjustedView = true; });
    map.on('dblclick', function () { userAdjustedView = true; });
    mapEl.addEventListener('wheel', function () { userAdjustedView = true; }, { passive: true });
    mapEl.addEventListener('touchstart', function (event) {
      if (event.touches && event.touches.length > 1) userAdjustedView = true;
    }, { passive: true });
    var zoomControlEl = mapEl.querySelector('.leaflet-control-zoom');
    if (zoomControlEl) {
      // Leaflet останавливает всплытие клика от кнопок +/−, поэтому слушаем сами ссылки
      Array.prototype.forEach.call(zoomControlEl.querySelectorAll('a'), function (btn) {
        btn.addEventListener('click', function () { userAdjustedView = true; });
      });
    }
    mapEl.addEventListener('keydown', function (event) {
      var key = event.key;
      if (key === '+' || key === '-' || key === '=' || key === '_' || key.indexOf('Arrow') === 0) {
        userAdjustedView = true;
      }
    });

    function fitRussia(animate) {
      userAdjustedView = false;
      var opts = fitPadding();
      opts.animate = Boolean(animate) && !prefersReducedMotion();
      opts.duration = 0.8;
      map.fitBounds(markerBounds(), opts);
    }

    function goToOverview() {
      clearSearchInput();
      clearSelection();
      fitRussia(true);
    }

    if (homeBtn) {
      homeBtn.addEventListener('click', function () {
        clearSearchInput();
        clearSelection();
        focusCityOnMap(origin, true);
      });
    }

    if (fitBtn) fitBtn.addEventListener('click', goToOverview);
    if (overviewBtn) overviewBtn.addEventListener('click', goToOverview);

    if (panelClose) {
      panelClose.addEventListener('click', function () {
        var trigger = activeTrigger;
        var wasCustom = Boolean(activeCity && activeCity.custom);
        clearSelection();
        if (wasCustom) clearSearchInput();
        if (trigger && document.contains(trigger)) {
          try { trigger.focus({ preventScroll: true }); } catch (error) { trigger.focus(); }
        }
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && panel && !panel.hidden) {
        var trigger = activeTrigger;
        var wasCustom = Boolean(activeCity && activeCity.custom);
        clearSelection();
        if (wasCustom) clearSearchInput();
        if (trigger && document.contains(trigger)) {
          try { trigger.focus({ preventScroll: true }); } catch (error) { trigger.focus(); }
        }
      }
    });

    map.on('click', function () {
      if (activeCity) {
        var wasCustom = Boolean(activeCity.custom);
        clearSelection();
        if (wasCustom) clearSearchInput();
      }
    });

    // «Уточнить поездку» / «Заказать поездку»: подставляем выбранный город в существующую
    // форму заявки (#lead-to, #lead-comment) и даём main.js плавно прокрутить к #lead-form.
    formLinks.forEach(function (link) {
      link.addEventListener('click', function () {
        var isOrigin = link.getAttribute('data-route-origin') === '1';
        var cityName = link.getAttribute('data-route-city') || '';
        if (isOrigin || !cityName) return;

        var toInput = document.getElementById('quick-to') || document.getElementById('lead-to');
        if (toInput) {
          toInput.value = cityName;
          toInput.dispatchEvent(new Event('input', { bubbles: true }));
        }

        var commentInput = document.getElementById('quick-comment') || document.getElementById('lead-comment');
        if (commentInput) {
          var existing = commentInput.value.trim();
          if (!existing || existing.indexOf('Интересует направление:') === 0) {
            commentInput.value = 'Интересует направление: Белгород — ' + cityName + '.';
            commentInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      });
    });

    function syncZoomState() {
      mapEl.setAttribute('data-map-zoom', String(map.getZoom()));
    }

    map.on('zoomend', function () {
      syncTileState();
      updateMarkerClusters();
      updateLabels();
      syncZoomState();
    });
    map.on('moveend', function () {
      updateMarkerClusters();
      updateLabels();
      syncZoomState();
    });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(function () {
        map.invalidateSize();
        // Если открыт обзор «вся Россия» (город не выбран и пользователь не двигал карту),
        // после изменения размера/масштаба страницы заново вписываем Россию в контейнер.
        if (!activeCity && !userAdjustedView) {
          fitRussia(false);
        }
        updateMarkerClusters();
        updateLabels();
        refreshArcStyles();
        syncZoomState();
      }, 140);
    });

    // Страховка для изменения размеров контейнера без события window.resize
    // (например, пересчёт layout после загрузки шрифтов или смены масштаба).
    if (typeof ResizeObserver === 'function') {
      var lastCanvasWidth = mapEl.clientWidth;
      var canvasResizeTimer = null;
      var canvasObserver = new ResizeObserver(function () {
        var width = mapEl.clientWidth;
        if (!width || width === lastCanvasWidth) return;
        lastCanvasWidth = width;
        window.clearTimeout(canvasResizeTimer);
        canvasResizeTimer = window.setTimeout(function () {
          map.invalidateSize();
          if (!activeCity && !userAdjustedView) {
            fitRussia(false);
          }
          updateMarkerClusters();
          updateLabels();
          refreshArcStyles();
          syncZoomState();
        }, 140);
      });
      canvasObserver.observe(mapEl);
    }

    // Начальный вид: вся Россия
    fitRussia(false);

    function markRegionPaths() {
      var paths = root.querySelectorAll('.leaflet-base-pane path');
      Array.prototype.forEach.call(paths, function (pathEl) {
        if (pathEl.getAttribute('fill') === 'none' && !pathEl.classList.contains('country-boundary')) {
          pathEl.classList.add('region-boundary');
        }
      });
    }

    window.requestAnimationFrame(function () {
      map.invalidateSize();
      syncTileState();
      updateMarkerClusters();
      updateLabels();
      markRegionPaths();
      syncZoomState();
      if (loadingEl) loadingEl.classList.add('is-hidden');
    });

    window.addEventListener('load', function () {
      map.invalidateSize();
      syncTileState();
      updateMarkerClusters();
      updateLabels();
      syncZoomState();
      if (loadingEl) loadingEl.classList.add('is-hidden');
    });
  }

  // ---------- Ленивая загрузка Leaflet для карты ниже первого экрана ----------

  var leafletLoaderPromise = null;

  // Карта находится ниже первого экрана, поэтому Leaflet и данные загружаются
  // лениво — при приближении к секции #directions.
  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletLoaderPromise) return leafletLoaderPromise;

    leafletLoaderPromise = new Promise(function (resolve, reject) {
      var cssHref = 'assets/vendor/leaflet/leaflet.css';
      var jsSrc = 'assets/vendor/leaflet/leaflet.js';

      var link = document.querySelector('link[data-leaflet-loader]');
      if (!link) {
        link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = cssHref;
        link.setAttribute('data-leaflet-loader', 'css');
        document.head.appendChild(link);
      }

      var script = document.querySelector('script[data-leaflet-loader]');
      var jsDone = false;
      var cssDone = false;
      var failed = false;

      function maybeResolve() {
        if (!failed && jsDone && cssDone) resolve();
      }

      if (window.L) {
        jsDone = true;
      } else if (script) {
        script.addEventListener('load', function () { jsDone = true; maybeResolve(); });
        script.addEventListener('error', function () { failed = true; reject(new Error('leaflet_load_failed')); });
        if (script.getAttribute('data-loaded') === '1') jsDone = true;
      } else {
        script = document.createElement('script');
        script.src = jsSrc;
        script.async = true;
        script.setAttribute('data-leaflet-loader', 'js');
        script.addEventListener('load', function () {
          script.setAttribute('data-loaded', '1');
          jsDone = true;
          maybeResolve();
        });
        script.addEventListener('error', function () { failed = true; reject(new Error('leaflet_load_failed')); });
        document.head.appendChild(script);
      }

      if (link.getAttribute('data-loaded') === '1' || link.sheet) {
        cssDone = true;
      } else {
        link.addEventListener('load', function () {
          link.setAttribute('data-loaded', '1');
          cssDone = true;
          maybeResolve();
        });
        link.addEventListener('error', function () { failed = true; reject(new Error('leaflet_css_failed')); });
      }

      maybeResolve();
    });

    return leafletLoaderPromise;
  }

  function boot() {
    var mapEl = document.getElementById('route-map');
    if (!mapEl) return;

    var root = mapEl.closest ? mapEl.closest('[data-route-map]') : null;
    if (!root) root = mapEl.parentNode;
    var loadingEl = root.querySelector ? root.querySelector('[data-map-loading]') : null;
    var isLazy = Boolean(root.hasAttribute && root.hasAttribute('data-map-lazy'));
    var started = false;

    function start() {
      if (started) return;
      started = true;

      var leafletReady;
      if (window.L) {
        leafletReady = Promise.resolve();
      } else if (isLazy) {
        leafletReady = loadLeaflet();
      } else {
        leafletReady = Promise.reject(new Error('leaflet_not_loaded'));
      }

      leafletReady
        .then(function () {
          if (typeof window.L === 'undefined') throw new Error('leaflet_not_loaded');
          return Promise.all([
            fetchJson(ROUTES_URL),
            fetchJson(BASEMAP_URL).catch(function () { return null; })
          ]);
        })
        .then(function (results) {
          initMap(mapEl, root, results[0], results[1]);
          mapEl.setAttribute('data-map-ready', '1');
        })
        .catch(function (error) {
          var code = error && error.message;
          var isLeafletError = code === 'leaflet_not_loaded' || code === 'leaflet_load_failed' || code === 'leaflet_css_failed';
          showLoadError(
            root,
            loadingEl,
            isLeafletError
              ? 'Не удалось загрузить библиотеку карты. Обновите страницу и попробуйте снова.'
              : 'Не удалось загрузить карту направлений. Обновите страницу и попробуйте снова.'
          );
        });
    }

    if (isLazy && 'IntersectionObserver' in window) {
      // Инициализируем карту заранее — за 600px до попадания секции в экран,
      // чтобы к моменту просмотра она уже была готова.
      var lazyObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            lazyObserver.disconnect();
            start();
          }
        });
      }, { rootMargin: '600px 0px' });
      lazyObserver.observe(mapEl);
    } else {
      start();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
