package com.sandrox.osservio.uni;

import android.app.Activity;
import com.sandrox.osservio.bridge.OsservioBinding;
import android.content.Context;
import io.dcloud.feature.uniapp.annotation.UniJSMethod;
import io.dcloud.feature.uniapp.common.UniModule;

public final class OsservioModule extends UniModule {
    @UniJSMethod(uiThread = false)
    public String exchange(String input) {
        Context context = mUniSDKInstance == null ? null : mUniSDKInstance.getContext();
        return OsservioBinding.exchange(context instanceof Activity ? (Activity) context : null, input);
    }
}
