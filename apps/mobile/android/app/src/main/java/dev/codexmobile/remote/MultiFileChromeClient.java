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
    private final ActivityResultLauncher<String> cameraPermission;
    private final Bridge bridge;
    private final Uri localOrigin;
    private ValueCallback<Uri[]> pendingSelection;
    private PermissionRequest pendingCamera;
    private boolean requestingCamera;

    MultiFileChromeClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
        localOrigin = Uri.parse(bridge.getLocalUrl());
        documentPicker = bridge.registerForActivityResult(new ActivityResultContracts.OpenMultipleDocuments(),
            documents -> finishSelection(documents.isEmpty() ? null : documents.toArray(new Uri[0])));
        cameraPermission = bridge.registerForActivityResult(new ActivityResultContracts.RequestPermission(), this::finishCameraPermission);
    }

    @Override
    public void onPermissionRequest(PermissionRequest request) {
        Uri origin = request.getOrigin();
        if (!Objects.equals(origin.getScheme(), localOrigin.getScheme()) ||
            !Objects.equals(origin.getAuthority(), localOrigin.getAuthority()) ||
            !Arrays.equals(request.getResources(), new String[]{ PermissionRequest.RESOURCE_VIDEO_CAPTURE })) {
            request.deny();
        } else if (ContextCompat.checkSelfPermission(bridge.getActivity(), Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[]{ PermissionRequest.RESOURCE_VIDEO_CAPTURE });
        } else if (requestingCamera) {
            request.deny();
        } else {
            pendingCamera = request;
            requestingCamera = true;
            cameraPermission.launch(Manifest.permission.CAMERA);
        }
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest request) {
        if (pendingCamera == request) pendingCamera = null;
    }

    private void finishCameraPermission(boolean granted) {
        PermissionRequest request = pendingCamera;
        pendingCamera = null;
        requestingCamera = false;
        if (request == null) return;
        if (granted) request.grant(new String[]{ PermissionRequest.RESOURCE_VIDEO_CAPTURE });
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
