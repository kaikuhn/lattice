// Stand-in for every `gi://` and `resource:///org/gnome/shell/` import, which only exist
// inside a running GNOME Shell. Any property access, call or `new` returns another stub,
// so modules can be loaded. Code under test must not depend on values coming from here.
function stub(): any {
    return new Proxy(function () {}, {
        get(target, prop) {
            if (prop === 'prototype') return target.prototype;
            if (prop === Symbol.toPrimitive) return () => 0;
            return stub();
        },
        apply: () => stub(),
        construct: () => stub(),
    });
}

export default stub();
