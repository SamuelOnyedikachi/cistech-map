/**
 * core/features.js
 * API key resolution + feature gating.
 * Loaded before map.js. Attaches to window.Mahp.
 *
 * Desktop and mobile UI both call Mahp.hasFeature(id) — never hard-code
 * a separate mobile feature list.
 */
(function (global) {
  'use strict';

  var Mahp = global.Mahp || (global.Mahp = {});

  /**
   * Active client API key from ?api_key= / ?key=.
   * - Explicit key in URL (even if wrong or empty) is used as-is → server rejects invalid ones.
   * - No key in URL → '' and the api_key param is left off our own /api calls. The server
   *   treats keyless same-origin calls from its own pages as the first-party "site" client
   *   (SITE_TIER features), so the home map needs no key and no hardcoded demo key.
   */
  var explicitKey = null;
  try {
    var p = new URLSearchParams(global.location.search);
    var fromUrl = p.get('api_key') != null ? p.get('api_key') : p.get('key');
    if (fromUrl != null) explicitKey = String(fromUrl).trim();
  } catch (_) {}

  function getApiKey() {
    return explicitKey != null ? explicitKey : '';
  }

  function hasExplicitKey() {
    return explicitKey != null;
  }

  // Without an explicit key, strip the empty api_key= that call sites append to our own
  // /api URLs (an explicit empty key must still reach the server and be rejected).
  if (explicitKey == null && typeof global.fetch === 'function') {
    var origFetch = global.fetch.bind(global);
    global.fetch = function (input, init) {
      try {
        if (typeof input === 'string' && /[?&]api_key=(&|$)/.test(input)) {
          var u = new URL(input, global.location.href);
          if (u.origin === global.location.origin && u.pathname.indexOf('/api/') === 0 && u.searchParams.get('api_key') === '') {
            u.searchParams.delete('api_key');
            input = u.pathname + u.search + u.hash;
          }
        }
      } catch (_) {}
      return origFetch(input, init);
    };
  }

  /** null = unrestricted (no key privileges applied). Array = allow-list. */
  var enabledFeatures = null;

  function hasFeature(id) {
    if (!enabledFeatures) return true;
    return enabledFeatures.indexOf(id) !== -1 || enabledFeatures.indexOf('all') !== -1;
  }

  function setEnabledFeatures(list) {
    enabledFeatures = Array.isArray(list) ? list : null;
  }

  function getEnabledFeatures() {
    return enabledFeatures;
  }

  function hideEl(el) {
    if (el) el.style.display = 'none';
  }

  /**
   * Hide desktop chrome that the current API key does not allow.
   * Safe to call after DOM and config are ready. Mobile shell will add its
   * own gating later using the same hasFeature() checks.
   */
  function applyFeatureFlags(config) {
    var flags = (config && config.appFeatures) || {};
    var locBtn = document.querySelector('.sidebar-nav .nav-item[data-action="location"]');
    if (locBtn && !flags.locationSharing) {
      locBtn.style.display = 'none';
    }

    // Per-API-key allow-list
    if (!enabledFeatures) return;

    var navMap = {
      layers: 'layers',
      saved: 'saved_views',
      recents: 'recents',
      contributions: 'map_edit',
      location: 'trail',
      landmarks: 'nearest_landmark',
      share: 'share_embed',
      sharescreen: 'share_screen',
      missing: 'missing_place',
      business: 'business',
      edit: 'map_edit'
    };
    document.querySelectorAll('.sidebar-nav .nav-item[data-action]').forEach(function (btn) {
      var action = btn.getAttribute('data-action');
      if (action === 'contributions') {
        if (!hasFeature('missing_place') && !hasFeature('business') && !hasFeature('map_edit')) {
          hideEl(btn);
        }
        return;
      }
      var feat = navMap[action];
      if (feat && !hasFeature(feat)) hideEl(btn);
    });

    var toolbarMap = {
      'btn-satellite': 'satellite',
      'btn-3d': 'view_3d',
      'btn-measure': 'measure',
      'btn-area': 'area',
      'btn-mark-area': 'mark_area',
      'btn-route': 'route',
      'btn-group': 'group',
      'btn-freehand': 'freehand',
      'btn-polyline': 'polyline',
      'btn-text': 'text',
      'btn-polygon': 'polygon',
      'btn-fence': 'fence',
      'btn-barricade': 'barricade'
    };
    Object.keys(toolbarMap).forEach(function (id) {
      if (!hasFeature(toolbarMap[id])) hideEl(document.getElementById(id));
    });

    if (!hasFeature('color_palette')) hideEl(document.getElementById('color-palette'));
    if (!hasFeature('search')) {
      hideEl(
        document.getElementById('search-box') ||
          document.querySelector('.search-container') ||
          (document.getElementById('search-input') &&
            document.getElementById('search-input').closest('.search-bar, .map-search, .search-wrap'))
      );
      var si = document.getElementById('search-input');
      if (si) {
        var wrap = si.closest('div');
        if (wrap) hideEl(wrap);
      }
    }
    if (!hasFeature('import_export')) {
      hideEl(document.getElementById('btn-export-layers'));
      hideEl(document.getElementById('btn-import-layers'));
    }
    if (!hasFeature('undo')) {
      hideEl(document.getElementById('btn-undo'));
      hideEl(document.getElementById('btn-redo'));
    }
    // poi_markers / labels gated in their load paths when features restricted
  }

  Mahp.getApiKey = getApiKey;
  Mahp.hasExplicitKey = hasExplicitKey;
  Mahp.hasFeature = hasFeature;
  Mahp.setEnabledFeatures = setEnabledFeatures;
  Mahp.getEnabledFeatures = getEnabledFeatures;
  Mahp.hideEl = hideEl;
  Mahp.applyFeatureFlags = applyFeatureFlags;
})(typeof window !== 'undefined' ? window : globalThis);
