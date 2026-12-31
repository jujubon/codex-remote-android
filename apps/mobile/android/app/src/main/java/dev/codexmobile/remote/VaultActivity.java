package dev.codexmobile.remote;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.BaseAdapter;
import android.widget.ListView;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.SecretKey;

public final class VaultActivity extends AppCompatActivity {
    static final String CLIP_LABEL = "RoveDock 私密密码";
    private static final int EXPORT = 401, IMPORT = 402;
    private static final int INK = 0xff241f32, ACCENT = 0xff513ab2, MUTED = 0xff665f74, BG = 0xfff7f6fa;
    private static final int TINT = 0xffede8fc, LINE = 0xffe4e0eb;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private VaultStorage storage;
    private SecretKey sessionKey;
    private JSONArray entries;
    private AlertDialog dialog;
    private CancellationSignal authentication;
    private boolean resumed;
    private boolean authorized;
    private boolean processingBackup;
    private byte[] sealedExport;
    private Uri pendingImport;
    private LinearLayout root;
    private ListView rows;
    private EditText search;
    private TextView counter;
    private Button favorites;
    private Button clear;
    private VaultAdapter adapter;
    private boolean favoritesOnly;
    private boolean firstOpen = true;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (android.os.Build.VERSION.SDK_INT < 30) { finish(); return; }
        storage = new VaultStorage(this);
        locked("");
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        if (authorized && storage != null) unlockAuthenticated();
        else if (firstOpen && storage != null && !isFinishing()) {
            firstOpen = false;
            authenticate();
        }
    }

    @Override protected void onPause() {
        resumed = false;
        if (sessionKey != null) locked("");
        super.onPause();
    }

    @Override protected void onDestroy() {
        if (authentication != null) authentication.cancel();
        dismissDialog();
        sessionKey = null;
        entries = null;
        sealedExport = null;
        worker.shutdown();
        super.onDestroy();
    }

    private void locked(String message) {
        if (getCurrentFocus() != null) getSystemService(InputMethodManager.class)
                .hideSoftInputFromWindow(getCurrentFocus().getWindowToken(), 0);
        dismissDialog();
        sessionKey = null;
        entries = null;
        if (rows != null) rows.setAdapter(null);
        rows = null;
        search = null;
        counter = null;
        adapter = null;
        clear = null;
        favorites = null;
        favoritesOnly = false;
        page(false);
        LinearLayout card = column();
        card.setBackground(surface(Color.WHITE));
        card.setPadding(dp(18), dp(22), dp(18), dp(18));
        card.addView(heading("已锁定", 22));
        card.addView(text(message.isEmpty() ? "使用系统支持的人脸、指纹或锁屏凭据解锁。" : message, 15, MUTED));
        card.addView(button(pendingImport != null ? "解锁并导入" : "解锁密码箱", true, this::authenticate));
        addWithTopGap(root, card, 18);
    }

    private void authenticate() {
        if (authentication != null) return;
        if (!getSystemService(KeyguardManager.class).isDeviceSecure()) {
            locked("请先在系统设置中设置锁屏 PIN、图案或密码。");
            return;
        }
        authentication = new CancellationSignal();
        new BiometricPrompt.Builder(this).setTitle("解锁密码箱")
                .setConfirmationRequired(false)
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG
                        | BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                .build().authenticate(authentication, getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        authentication = null;
                        if (isFinishing() || isDestroyed()) return;
                        authorized = true;
                        if (resumed) unlockAuthenticated();
                    }

                    @Override public void onAuthenticationError(int code, CharSequence message) {
                        authentication = null;
                        if (!isFinishing() && !isDestroyed()) locked("验证未完成，可以重新解锁。");
                    }
                });
    }

    private void unlockAuthenticated() {
        authorized = false;
        try {
            sessionKey = storage.unlock();
            entries = storage.load(sessionKey);
            unlocked();
            if (pendingImport != null) {
                Uri uri = pendingImport;
                pendingImport = null;
                backupPassword(false, uri);
            }
        } catch (Exception failure) {
            locked("本机密码箱无法解锁。请确认锁屏凭据仍可用。");
        }
    }

    private void page(boolean open) {
        root = column();
        root.setBackgroundColor(BG);
        root.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        root.setFocusableInTouchMode(true);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            var bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            view.setPadding(bars.left + dp(14), bars.top + dp(8), bars.right + dp(14), bars.bottom + dp(8));
            return insets;
        });
        setContentView(root);
        LinearLayout header = row();
        header.addView(link("返回", this::finish));
        TextView title = heading("密码箱", 20);
        title.setGravity(android.view.Gravity.CENTER);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        Button lock = link("锁定", () -> locked(""));
        if (!open) lock.setVisibility(View.INVISIBLE);
        header.addView(lock);
        root.addView(header);
        ViewCompat.requestApplyInsets(root);
    }

    private void unlocked() {
        page(true);
        LinearLayout bar = row();
        bar.setBackground(surface(Color.WHITE));
        search = input("搜索名称、账号", 160, false);
        search.setBackground(null);
        search.setTextColor(INK);
        search.setHintTextColor(MUTED);
        search.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING | EditorInfo.IME_ACTION_SEARCH);
        search.setOnEditorActionListener((view, action, event) -> {
            if (action != EditorInfo.IME_ACTION_SEARCH) return false;
            hideKeyboard();
            return true;
        });
        bar.addView(search, new LinearLayout.LayoutParams(0, -2, 1));
        clear = link("清空", () -> search.setText(""));
        bar.addView(clear);
        addWithTopGap(root, bar, 8);

        LinearLayout tools = row();
        favorites = link("☆ 常用", () -> {
            favoritesOnly = !favoritesOnly;
            refreshEntries();
        });
        tools.addView(favorites);
        counter = text("", 13, MUTED);
        counter.setGravity(android.view.Gravity.CENTER);
        tools.addView(counter, new LinearLayout.LayoutParams(0, -2, 1));
        tools.addView(link("备份与恢复", this::backupMenu));
        addWithTopGap(root, tools, 4);
        rows = new ListView(this);
        rows.setDivider(new android.graphics.drawable.ColorDrawable(LINE));
        rows.setDividerHeight(1); // One physical pixel, matching the thin separators in grouped lists.
        rows.setBackground(surface(Color.WHITE));
        rows.setClipToOutline(true);
        rows.setSaveEnabled(false);
        rows.setFastScrollEnabled(true);
        rows.setOnScrollListener(new android.widget.AbsListView.OnScrollListener() {
            public void onScrollStateChanged(android.widget.AbsListView view, int state) {
                if (state == SCROLL_STATE_TOUCH_SCROLL) hideKeyboard();
            }
            public void onScroll(android.widget.AbsListView view, int first, int visible, int count) {}
        });
        root.addView(rows, new LinearLayout.LayoutParams(-1, 0, 1));
        TextView empty = text("", 15, MUTED);
        empty.setGravity(android.view.Gravity.CENTER);
        empty.setBackground(surface(Color.WHITE));
        root.addView(empty, new LinearLayout.LayoutParams(-1, 0, 1));
        rows.setEmptyView(empty);
        adapter = new VaultAdapter();
        rows.setAdapter(adapter);
        addWithTopGap(root, button("＋  添加密码", true, () -> edit(-1)), 10);
        refreshEntries();
        search.addTextChangedListener(new TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            public void onTextChanged(CharSequence s, int start, int before, int count) { refreshEntries(); }
            public void afterTextChanged(Editable s) {}
        });
        root.requestFocus();
    }

    private void hideKeyboard() {
        if (search == null || !search.hasFocus()) return;
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(search.getWindowToken(), 0);
        root.requestFocus();
    }

    private void refreshEntries() {
        if (entries == null || rows == null) return;
        String query = search.getText().toString();
        clear.setVisibility(query.isEmpty() ? View.GONE : View.VISIBLE);
        favorites.setText(favoritesOnly ? "★ 常用" : "☆ 常用");
        favorites.setSelected(favoritesOnly);
        favorites.setBackground(new RippleDrawable(ColorStateList.valueOf(0x24513ab2),
                surface(favoritesOnly ? TINT : Color.TRANSPARENT), null));
        adapter.indices = VaultIndex.select(entries, query, favoritesOnly);
        counter.setText(adapter.getCount() + " 项");
        ((TextView) rows.getEmptyView()).setText(!query.trim().isEmpty() ? "没有匹配的记录" :
                favoritesOnly ? "点一下常用，返回全部记录\n点击星标即可置顶" : "还没有密码记录\n添加后会在本机加密保存");
        adapter.notifyDataSetChanged();
        rows.setSelection(0);
    }

    private void toggleFavorite(int index) {
        if (sessionKey == null) return;
        try {
            JSONArray next = new JSONArray(entries.toString());
            JSONObject item = next.getJSONObject(index);
            item.put("favorite", !item.optBoolean("favorite"));
            save(next);
        } catch (Exception failure) { toast("无法更新常用密码。"); }
    }

    private final class EntryRow extends LinearLayout {
        int source;
        final TextView name = heading("", 16);
        final TextView account = text("", 13, MUTED);
        final Button star = link("", () -> toggleFavorite(source));
        final Button copy = link("复制", () -> {
            if (entries != null) copyPassword(entries.optJSONObject(source).optString("password"));
        });
        EntryRow() {
            super(VaultActivity.this);
            setGravity(android.view.Gravity.CENTER_VERTICAL);
            setMinimumHeight(dp(68));
            setPadding(dp(2), dp(7), dp(6), dp(7));
            star.setTextSize(20);
            star.setPadding(0, 0, 0, 0);
            addView(star, new LayoutParams(dp(48), dp(48)));
            LinearLayout label = column();
            label.setGravity(android.view.Gravity.CENTER_VERTICAL);
            label.setMinimumHeight(dp(52));
            for (TextView field : new TextView[]{name, account}) {
                field.setPadding(0, dp(1), dp(4), dp(1));
                field.setSingleLine(true);
                field.setEllipsize(android.text.TextUtils.TruncateAt.END);
                label.addView(field, new LayoutParams(-1, -2));
            }
            label.setBackground(new RippleDrawable(ColorStateList.valueOf(0x18513ab2), surface(Color.TRANSPARENT), null));
            label.setOnClickListener(v -> { if (entries != null) showPassword(source); });
            label.setOnLongClickListener(v -> { edit(source); return true; });
            addView(label, new LayoutParams(0, -2, 1));
            addView(copy);
        }
        void bind(int index) {
            source = index;
            JSONObject item = entries.optJSONObject(source);
            String title = item.optString("title");
            name.setText(title);
            String user = item.optString("account");
            account.setText(user.isEmpty() ? "••••••••" : user);
            boolean pinned = item.optBoolean("favorite");
            star.setText(pinned ? "★" : "☆");
            star.setTextColor(pinned ? ACCENT : MUTED);
            star.setContentDescription((pinned ? "取消常用 " : "设为常用 ") + title);
            copy.setContentDescription("复制密码 " + title);
        }
    }

    private final class VaultAdapter extends BaseAdapter {
        java.util.List<Integer> indices = java.util.Collections.emptyList();
        @Override public int getCount() { return indices.size(); }
        @Override public Integer getItem(int position) { return indices.get(position); }
        @Override public long getItemId(int position) { return getItem(position); }
        @Override public View getView(int position, View recycled, android.view.ViewGroup parent) {
            EntryRow cell = recycled instanceof EntryRow ? (EntryRow) recycled : new EntryRow();
            cell.bind(getItem(position));
            return cell;
        }
    }

    private void showPassword(int index) {
        if (sessionKey == null) return;
        JSONObject entry = entries.optJSONObject(index);
        TextView value = text("••••••••", 18, INK);
        value.setTypeface(Typeface.MONOSPACE);
        value.setBackground(surface(TINT));
        value.setPadding(dp(14), dp(12), dp(14), dp(12));
        LinearLayout details = form();
        if (!entry.optString("account").isEmpty()) details.addView(text(entry.optString("account"), 15, MUTED));
        details.addView(value);
        Button reveal = link("显示密码", () -> {});
        reveal.setOnClickListener(v -> {
            if (sessionKey == null) return;
            reveal.setSelected(!reveal.isSelected());
            value.setText(reveal.isSelected() ? entry.optString("password") : "••••••••");
            reveal.setText(reveal.isSelected() ? "隐藏密码" : "显示密码");
        });
        details.addView(reveal);
        AlertDialog detail = new AlertDialog.Builder(this).setTitle(entry.optString("title")).setView(details)
                .setNegativeButton("关闭", null)
                .setNeutralButton("编辑", (ignored, which) -> edit(index))
                .setPositiveButton("复制", (dialog, which) -> copyPassword(entry.optString("password"))).create();
        display(detail);
    }

    private void copyPassword(String value) {
        if (sessionKey == null) return;
        ClipboardManager clipboard = getSystemService(ClipboardManager.class);
        String label = CLIP_LABEL + " " + UUID.randomUUID();
        ClipData clip = ClipData.newPlainText(label, value);
        PersistableBundle extras = new PersistableBundle();
        extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
        clip.getDescription().setExtras(extras);
        clipboard.setPrimaryClip(clip);
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            var description = clipboard.getPrimaryClipDescription();
            if (description != null && label.contentEquals(description.getLabel())) clipboard.clearPrimaryClip();
        }, 45_000);
        toast("已复制密码");
    }

    private void edit(int index) {
        if (sessionKey == null) return;
        JSONObject existing = entries.optJSONObject(index);
        LinearLayout fields = form();
        EditText title = input("名称", 120, false);
        EditText account = input("账号（可选）", 320, false);
        EditText password = input("密码", 512, true);
        if (existing != null) {
            title.setText(existing.optString("title"));
            account.setText(existing.optString("account"));
            password.setText(existing.optString("password"));
        }
        addField(fields, "名称", title);
        addField(fields, "账号（可选）", account);
        addField(fields, "密码", password);
        AlertDialog.Builder builder = new AlertDialog.Builder(this).setTitle(existing == null ? "添加密码" : "编辑密码")
                .setView(fields).setNegativeButton("取消", null).setPositiveButton("保存", null);
        if (existing != null) builder.setNeutralButton("删除", (ignored, which) -> confirmDelete(index));
        AlertDialog editor = builder.create();
        display(editor);
        editor.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String label = title.getText().toString().trim();
            if (label.isEmpty()) { title.setError("请输入名称"); return; }
            if (password.length() == 0) { password.setError("请输入密码"); return; }
            try {
                JSONObject replacement = new JSONObject().put("id", existing == null ? UUID.randomUUID().toString() : existing.getString("id"))
                        .put("title", label).put("account", account.getText().toString().trim())
                        .put("password", password.getText().toString());
                if (existing != null && existing.optBoolean("favorite")) replacement.put("favorite", true);
                JSONArray next = new JSONArray(entries.toString());
                if (index < 0) next.put(replacement);
                else next.put(index, replacement);
                save(next);
                if (index < 0) {
                    favoritesOnly = false;
                    search.setText("");
                    rows.setSelection(adapter.indices.indexOf(next.length() - 1));
                }
                password.getText().clear();
                editor.dismiss();
            } catch (Exception failure) { toast("保存失败，原有记录已保留。"); }
        });
    }

    private void confirmDelete(int index) {
        display(new AlertDialog.Builder(this).setTitle("删除这条密码？").setMessage("删除后只能从此前导出的备份恢复。")
                .setNegativeButton("取消", null).setPositiveButton("删除", (dialog, which) -> {
                    try {
                        JSONArray next = new JSONArray(entries.toString());
                        next.remove(index);
                        save(next);
                    } catch (Exception failure) { toast("删除失败。"); }
                }).create());
    }

    private void save(JSONArray next) throws Exception {
        if (sessionKey == null) return;
        storage.save(sessionKey, next);
        entries = next;
        refreshEntries();
    }

    private void backupMenu() {
        if (processingBackup) { toast("正在处理备份。"); return; }
        display(new AlertDialog.Builder(this).setTitle("备份与恢复")
                .setMessage("换机或卸载前请导出加密备份。恢复时需要备份文件和独立口令。")
                .setPositiveButton("导出备份", (ignored, which) -> backupPassword(true, null))
                .setNeutralButton("导入备份", (ignored, which) -> chooseImport()).setNegativeButton("关闭", null).create());
    }

    private void chooseImport() {
        Intent open = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        startActivityForResult(open, IMPORT);
    }

    private void backupPassword(boolean exporting, Uri uri) {
        if (sessionKey == null || processingBackup) return;
        LinearLayout fields = form();
        EditText password = input(exporting ? "备份口令（至少 12 个字符）" : "备份口令", 128, true);
        EditText again = input("再次输入备份口令", 128, true);
        fields.addView(password);
        if (exporting) fields.addView(again);
        AlertDialog prompt = new AlertDialog.Builder(this).setTitle(exporting ? "加密导出" : "恢复加密备份")
                .setMessage(exporting ? "请妥善保存这个口令。换机恢复时需要它。" : "导入会保留密码箱中的现有条目。")
                .setView(fields).setNegativeButton("取消", null).setPositiveButton(exporting ? "继续" : "导入", null).create();
        display(prompt);
        prompt.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            if (password.length() < 12) { password.setError("口令至少 12 个字符"); return; }
            if (exporting && !password.getText().toString().contentEquals(again.getText())) { again.setError("两次口令不一致"); return; }
            char[] secret = new char[password.length()];
            password.getText().getChars(0, password.length(), secret, 0);
            password.getText().clear();
            again.getText().clear();
            prompt.dismiss();
            SecretKey origin = sessionKey;
            byte[] clear = exporting ? entries.toString().getBytes(StandardCharsets.UTF_8) : null;
            processingBackup = true;
            toast(exporting ? "正在加密备份…" : "正在验证备份…");
            worker.execute(() -> {
                try {
                    if (exporting) {
                        byte[] data = VaultStorage.exportBackup(clear, secret);
                        runOnUiThread(() -> {
                            if (sessionKey != origin) return;
                            sealedExport = data;
                            Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                                    .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, "RoveDock-密码箱.vault");
                            startActivityForResult(create, EXPORT);
                        });
                    } else {
                        JSONArray imported = VaultStorage.importBackup(readBackup(uri), secret);
                        runOnUiThread(() -> { if (sessionKey == origin) mergeBackup(imported); });
                    }
                } catch (Exception failure) {
                    runOnUiThread(() -> { if (sessionKey == origin) toast(exporting ? "无法生成备份。" : "备份口令错误或文件已损坏。"); });
                } finally {
                    Arrays.fill(secret, '\0');
                    if (clear != null) Arrays.fill(clear, (byte) 0);
                    runOnUiThread(() -> processingBackup = false);
                }
            });
        });
    }

    private byte[] readBackup(Uri uri) throws Exception {
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input == null) throw new IllegalArgumentException();
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            for (int count; (count = input.read(buffer)) != -1;) {
                if (output.size() + count > VaultStorage.MAX_BYTES) throw new IllegalArgumentException();
                output.write(buffer, 0, count);
            }
            return output.toByteArray();
        }
    }

    private void mergeBackup(JSONArray incoming) {
        try {
            JSONArray next = new JSONArray(entries.toString());
            Set<String> present = new HashSet<>();
            for (int index = 0; index < next.length(); index++) present.add(next.getJSONObject(index).getString("id"));
            int before = next.length();
            for (int index = 0; index < incoming.length(); index++) {
                JSONObject entry = incoming.getJSONObject(index);
                if (present.add(entry.getString("id"))) next.put(entry);
            }
            if (next.length() != before) save(next);
            toast("已导入 " + (next.length() - before) + " 条密码。");
        } catch (Exception failure) { toast("无法写入备份，原有记录已保留。"); }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        Uri uri = result == Activity.RESULT_OK && data != null ? data.getData() : null;
        if (request == IMPORT && uri != null) {
            pendingImport = uri;
            locked("重新验证后导入加密备份。");
        }
        if (request == EXPORT) {
            byte[] payload = sealedExport;
            sealedExport = null;
            if (uri == null || payload == null) return;
            worker.execute(() -> {
                try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
                    if (output == null) throw new IllegalArgumentException();
                    output.write(payload);
                    runOnUiThread(() -> toast("加密备份已保存。"));
                } catch (Exception failure) { runOnUiThread(() -> toast("无法写入备份文件。")); }
            });
        }
    }

    private void dismissDialog() {
        if (dialog != null) { dialog.dismiss(); dialog = null; }
    }

    private void display(AlertDialog next) {
        dismissDialog();
        dialog = next;
        if (next.getWindow() != null) next.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        next.setOnDismissListener(ignored -> { if (dialog == next) dialog = null; });
        next.show();
        next.findViewById(android.R.id.content).setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
    }

    private int dp(int value) { return Math.round(getResources().getDisplayMetrics().density * value); }
    private void toast(String text) { android.widget.Toast.makeText(this, text, android.widget.Toast.LENGTH_SHORT).show(); }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setSaveEnabled(false);
        return layout;
    }

    private LinearLayout row() {
        LinearLayout layout = new LinearLayout(this);
        layout.setGravity(android.view.Gravity.CENTER_VERTICAL);
        return layout;
    }

    private LinearLayout form() {
        LinearLayout fields = column();
        fields.setPadding(dp(20), dp(8), dp(20), dp(6));
        return fields;
    }

    private void addWithTopGap(LinearLayout parent, View child, int gap) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(gap);
        parent.addView(child, params);
    }

    private void addField(LinearLayout parent, String caption, EditText field) {
        field.setId(View.generateViewId());
        TextView label = text(caption, 13, MUTED);
        label.setLabelFor(field.getId());
        addWithTopGap(parent, label, 6);
        parent.addView(field, new LinearLayout.LayoutParams(-1, -2));
    }

    private TextView heading(String value, int size) {
        TextView view = text(value, size, INK);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }

    private TextView text(String value, int size, int color) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setPadding(0, dp(5), 0, dp(5));
        view.setSaveEnabled(false);
        return view;
    }

    private EditText input(String hint, int length, boolean password) {
        EditText field = new EditText(this);
        field.setHint(hint);
        field.setTextSize(16);
        field.setMinHeight(dp(48));
        field.setSingleLine(true);
        field.setSaveEnabled(false);
        field.setInputType(InputType.TYPE_CLASS_TEXT | (password ? InputType.TYPE_TEXT_VARIATION_PASSWORD : InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS));
        field.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING | EditorInfo.IME_ACTION_DONE);
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        field.setBackground(surface(BG));
        field.setPadding(dp(12), dp(8), dp(12), dp(8));
        field.setFilters(new InputFilter[]{ new InputFilter.LengthFilter(length) });
        return field;
    }

    private Button link(String title, Runnable action) {
        Button button = button(title, false, action);
        button.setMinWidth(dp(48));
        button.setMinimumWidth(dp(48));
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x24513ab2), surface(Color.TRANSPARENT), null));
        return button;
    }

    private Button button(String title, boolean primary, Runnable action) {
        Button button = new Button(this);
        button.setText(title);
        button.setTextSize(14);
        button.setTextColor(primary ? Color.WHITE : ACCENT);
        button.setAllCaps(false);
        button.setStateListAnimator(null);
        button.setElevation(0);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(primary ? 0x33ffffff : 0x24513ab2),
                surface(primary ? ACCENT : TINT), null));
        button.setPadding(dp(10), dp(8), dp(10), dp(8));
        button.setMinHeight(dp(48));
        button.setOnClickListener(view -> action.run());
        return button;
    }

    private GradientDrawable surface(int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(color == Color.WHITE ? 14 : color == BG ? 10 : 12));
        if (color == Color.WHITE || color == BG) shape.setStroke(1, LINE);
        return shape;
    }
}
