package dev.codexmobile.remote;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;

import java.util.Arrays;
import java.util.Objects;

final class MultiFileChromeClient extends BridgeWebChromeClient {
    private final ActivityResultLauncher<String[]> documentPicker;
    private final ActivityResultLauncher<String> mediaPermission;
    private final Bridge bridge;
    private final Uri localOrigin;
    private ValueCallback<Uri[]> pendingSelection;
    private PermissionRequest pendingMedia;
    private boolean requestingMedia;

    MultiFileChromeClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
        localOrigin = Uri.parse(bridge.getLocalUrl());
        documentPicker = bridge.registerForActivityResult(new ActivityResultContracts.OpenMultipleDocuments(),
            documents -> finishSelection(documents.isEmpty() ? null : documents.toArray(new Uri[0])));
        mediaPermission = bridge.registerForActivityResult(new ActivityResultContracts.RequestPermission(), this::finishMediaPermission);
    }

    @Override
    public void onPermissionRequest(PermissionRequest request) {
        Uri origin = request.getOrigin();
        String[] resources = request.getResources();
        String permission = Arrays.equals(resources, new String[]{ PermissionRequest.RESOURCE_VIDEO_CAPTURE }) ? Manifest.permission.CAMERA
            : Arrays.equals(resources, new String[]{ PermissionRequest.RESOURCE_AUDIO_CAPTURE }) ? Manifest.permission.RECORD_AUDIO : null;
        if (!Objects.equals(origin.getScheme(), localOrigin.getScheme()) ||
            !Objects.equals(origin.getAuthority(), localOrigin.getAuthority()) ||
            permission == null) {
            request.deny();
        } else if (ContextCompat.checkSelfPermission(bridge.getActivity(), permission) == PackageManager.PERMISSION_GRANTED) {
            request.grant(resources);
        } else if (requestingMedia) {
            request.deny();
        } else {
            pendingMedia = request;
            requestingMedia = true;
            mediaPermission.launch(permission);
        }
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest request) {
        if (pendingMedia == request) pendingMedia = null;
    }

    private void finishMediaPermission(boolean granted) {
        PermissionRequest request = pendingMedia;
        pendingMedia = null;
        requestingMedia = false;
        if (request == null) return;
        if (granted) request.grant(request.getResources());
        else request.deny();
    }

    @Override
    public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (params.getMode() != FileChooserParams.MODE_OPEN_MULTIPLE || params.isCaptureEnabled()) {
            return super.onShowFileChooser(view, callback, params);
        }

        String[] mimeTypes = Arrays.stream(params.getAcceptTypes())
            .filter(type -> type != null && !type.trim().isEmpty()).toArray(String[]::new);
        if (Arrays.stream(mimeTypes).anyMatch(type -> !type.contains("/"))) {
            return super.onShowFileChooser(view, callback, params);
        }

        if (pendingSelection != null) {
            callback.onReceiveValue(null);
            return true;
        }
        pendingSelection = callback;
        try {
            documentPicker.launch(mimeTypes.length == 0 ? new String[] { "*/*" } : mimeTypes);
            return true;
        } catch (ActivityNotFoundException error) {
            pendingSelection = null;
            return super.onShowFileChooser(view, callback, params);
        }
    }

    private void finishSelection(Uri[] documents) {
        ValueCallback<Uri[]> callback = pendingSelection;
        pendingSelection = null;
        if (callback != null) callback.onReceiveValue(documents);
    }
}
