package tn.oussamma.admin;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AdminPushPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
