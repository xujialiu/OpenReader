/**
 * Nearby text for the visible, vertically scrolling reader (#482). Injected
 * alongside holdStill in highlighter.ts. The Download indexer uses the default
 * manager. The installed continuous manager and iframe are exercised in
 * test/renderer/browsing.test.ts.
 */
export const BROWSING_SOURCE = `
  function keepNearbySections(manager) {
    if (!manager || manager.name !== 'continuous') return;
    var stage = manager.container;
    var views = manager.views;

    /* A destroyed iframe leaves a full-height slot. On redisplay epub.js
       measures the book before running its content hooks. A single section
       went from 1463 to 728 and back to 1463 px, moving all the text below
       it twice. Keep the slot's previous measurement through the unstyled
       pass. The content hook after sweep measures again with the current
       width, theme and Appearance, even when the initial height happened
       to match. Only this view owns its height. Resize clears the views. */
    function keepSlot(view) {
      var reframe = view.reframe;
      view.reframe = function (width, height) {
        if (!this.displayed && this.prevBounds && this.prevBounds.height > 0 &&
            this.prevBounds.width === width && this.settings.axis === 'vertical' &&
            this.layout.name === 'reflowable') {
          height = this.prevBounds.height;
        }
        return reframe.call(this, width, height);
      };
      return view;
    }
    views.all().forEach(keepSlot);
    var create = manager.createView;
    manager.createView = function () {
      return keepSlot(create.apply(this, arguments));
    };
    rendition.hooks.content.register(function (contents) {
      var view = views.all().find(function (item) { return item.contents === contents; });
      if (view && view.iframe && view.settings.axis === 'vertical' && view.layout.name === 'reflowable') {
        view.expand();
      }
    });

    /* Extend both the loaded range and the distance at which check() asks
       for neighbours. Pass the distance through holdStill so the same rest
       gate applies to every prepend, including recursive fills. */
    function reach(offset) {
      return Math.max(offset || manager.settings.offset || 0, 2 * stage.clientHeight);
    }
    manager.openreaderReach = reach;
    var check = manager.check;
    manager.check = function (left, top) {
      if (this.settings.axis !== 'vertical') return check.apply(this, arguments);
      return check.call(this, left, reach(top));
    };
    var update = manager.update;
    manager.update = function (offset) {
      if (this.settings.axis !== 'vertical') return update.apply(this, arguments);
      return update.call(this, reach(offset));
    };

    /* The library waits for 30 ms of silence before checking. During a
       continuous fling that can take several seconds. Use the current bounds
       when the queue reaches us, and show restored views while the finger is
       still moving. Calling update on every event would enqueue one destroy
       per distant slot per event, even for slots already empty. */
    var queued = false;
    var lastTop = null;
    function refresh(first) {
      queued = false;
      if (!first || views.first() !== first || !stage.clientHeight || manager.settings.axis !== 'vertical') return;
      lastTop = stage.scrollTop;
      var bounds = manager.bounds();
      var distance = reach();
      // Leave a screen of slack before unloading on a change of direction.
      var release = distance + stage.clientHeight;
      var loads = [];
      function load(view) {
        loads.push(view.display(manager.request).then(function () {
          if (view.displayed && views.indexOf(view) >= 0) view.show();
        }, function () {
          /* A new display can clear the list (#112). A failed speculative
             load can be retried by the manager's normal check. */
        }));
      }
      views.all().forEach(function (view) {
        if (view.displayed) {
          // Destroy only the document. Its measured slot stays until trim at rest.
          if (!manager.isVisible(view, release, release, bounds)) view.destroy();
        } else if (!view.iframe && manager.isVisible(view, distance, distance, bounds)) {
          load(view);
        }
      });
      if (stage.scrollTop + stage.clientHeight + distance >= stage.scrollHeight) {
        var next = views.last().section.next();
        if (next) load(manager.append(next));
      }
      return Promise.all(loads);
    }
    stage.addEventListener('scroll', function () {
      if (queued || !moving() || manager.settings.axis !== 'vertical') return;
      if (lastTop !== null && Math.abs(stage.scrollTop - lastTop) < stage.clientHeight / 4) return;
      queued = true;
      var first = views.first();
      manager.q.enqueue(function () { return refresh(first); });
    }, { passive: true });
  }
`;
