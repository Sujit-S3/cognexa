package com.suryasujit.cognexa;
import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.graphics.Color;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.widget.*;
import android.text.Editable;
import android.text.TextWatcher;
import androidx.browser.customtabs.CustomTabsIntent;
import java.util.Locale;
public final class MainActivity extends Activity {
  private static final int ACCENT=Color.parseColor("#087F76");
  private static final int INK=Color.parseColor("#172033");
  private SharedPreferences prefs;
  private EditText notes;
  private TextView counter;
  private boolean restoring=false;
  private int dp(int v){return (int)(getResources().getDisplayMetrics().density*v+.5f);}
  private TextView text(String value,int sp,int color){TextView t=new TextView(this);t.setText(value);t.setTextSize(sp);t.setTextColor(color);return t;}
  private Button button(String label,Runnable action){Button b=new Button(this);b.setText(label);b.setAllCaps(false);b.setMinHeight(dp(48));b.setOnClickListener(v->action.run());return b;}
  @Override public void onCreate(Bundle b){super.onCreate(b);
    prefs=getSharedPreferences("notebook",MODE_PRIVATE);
    ScrollView scroll=new ScrollView(this); scroll.setFillViewport(true);
    scroll.setOnApplyWindowInsetsListener((v,insets)-> {android.graphics.Insets sys=insets.getInsets(WindowInsets.Type.systemBars()); v.setPadding(sys.left,sys.top,sys.right,sys.bottom);return insets;});
    LinearLayout page=new LinearLayout(this);page.setOrientation(LinearLayout.VERTICAL);page.setPadding(dp(20),dp(20),dp(20),dp(28));page.setBackgroundColor(Color.parseColor("#F5F7FC"));scroll.addView(page);
    TextView brand=text("Cognexa",30,INK);brand.setTypeface(null,android.graphics.Typeface.BOLD);page.addView(brand);
    page.addView(text("Learn online · prepare offline",16,ACCENT));TextView badge=text("Android companion • test build",13,INK);badge.setPadding(0,dp(4),0,dp(12));page.addView(badge);
    page.addView(text("Online workspace",20,INK));
    page.addView(text("Opens the official live site in a secure browser tab. Online service requires internet and your existing account.",14,INK));
    page.addView(button("Course catalog",()->open("/catalog")));
page.addView(button("Sign in",()->open("/auth/login")));
page.addView(button("Student dashboard",()->open("/dashboard")));
page.addView(button("Instructor workspace",()->open("/instructor")));
page.addView(button("Certificate verification",()->open("/")));
    page.addView(text("Offline study notes",20,INK));
    page.addView(text("Stored only on this device. Not uploaded or synced. Works without internet.",14,INK));
    notes=new EditText(this); notes.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE|android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES); notes.setHint("Write study notes, goals and questions…"); notes.setMinLines(6);notes.setGravity(Gravity.TOP);notes.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(20000)}); notes.setText(prefs.getString("note",""));page.addView(notes);
    counter=text("",13,INK);page.addView(counter);refresh();
    notes.addTextChangedListener(new TextWatcher(){public void beforeTextChanged(CharSequence s,int start,int count,int after){}public void onTextChanged(CharSequence s,int start,int before,int count){prefs.edit().putString("note",s.toString()).apply();refresh();}public void afterTextChanged(Editable e){}});
    page.addView(button("Share notes…",()->{if(notes.getText().toString().trim().isEmpty()){Toast.makeText(this,"Add notes first",Toast.LENGTH_SHORT).show();return;}Intent i=new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,notes.getText().toString());startActivity(Intent.createChooser(i,"Share your notes"));}));
    page.addView(button("Clear local notes",()->new AlertDialog.Builder(this).setTitle("Clear notes?").setMessage("This permanently clears the notebook on this device only.").setNegativeButton("Cancel",null).setPositiveButton("Clear",(d,w)->notes.setText("")).show()));
    page.addView(text("Study checklist",20,INK));for(String task:new String[]{"Choose lesson","Review learning notes","Practice a quiz","Review progress"}){CheckBox check=new CheckBox(this);check.setText(task);check.setChecked(prefs.getBoolean("check:"+task,false));check.setOnCheckedChangeListener((v,selected)->prefs.edit().putBoolean("check:"+task,selected).apply());page.addView(check);}page.addView(text("AI tutor is not included in the hosted pilot.",14,INK));
    page.addView(text("Build 0.1 • No Play Store release. No in-app payments.",12,INK));setContentView(scroll);}
  private void refresh(){String t=notes.getText().toString();counter.setText(NoteRules.wordCount(t)+" words · "+t.length()+" characters");}
  private void open(String route){Uri u=Uri.parse("https://cognexa-avr0.onrender.com"+route);if(!RouteRules.allowed(u.toString())){Toast.makeText(this,"Link unavailable",Toast.LENGTH_SHORT).show();return;}try{new CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(this,u);}catch(android.content.ActivityNotFoundException e){Toast.makeText(this,"Install an HTTPS-capable browser to use the online workspace.",Toast.LENGTH_LONG).show();}}
}
