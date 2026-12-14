package com.sandrox.osservio.reactnative;

import android.app.Application;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.module.annotations.ReactModule;
import com.sandrox.osservio.bridge.OsservioBinding;

@ReactModule(name = OsservioModule.NAME)
public final class OsservioModule extends NativeOsservioSpec {
    static final String NAME = "Osservio";

    OsservioModule(ReactApplicationContext context) {
        super(context);
    }

    @Override public String getName() { return NAME; }

    @Override public String exchange(String input) {
        ReactApplicationContext context = getReactApplicationContext();
        return OsservioBinding.exchangeReactNative((Application) context.getApplicationContext(),
            context.getCurrentActivity(), input);
    }
}
