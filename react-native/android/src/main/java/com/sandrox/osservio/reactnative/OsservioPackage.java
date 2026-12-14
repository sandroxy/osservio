package com.sandrox.osservio.reactnative;

import com.facebook.react.BaseReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.module.model.ReactModuleInfo;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import java.util.Collections;

public final class OsservioPackage extends BaseReactPackage {
    @Override public NativeModule getModule(String name, ReactApplicationContext context) {
        return OsservioModule.NAME.equals(name) ? new OsservioModule(context) : null;
    }

    @Override public ReactModuleInfoProvider getReactModuleInfoProvider() {
        return () -> Collections.singletonMap(OsservioModule.NAME, new ReactModuleInfo(
            OsservioModule.NAME, OsservioModule.class.getName(), false, false, false, true));
    }
}
