import * as vscode from 'vscode';
import * as Jimp from 'jimp';
import * as cv from '@techstark/opencv-js';
import * as fs from 'fs';

import { printToConsole } from './extension';

export class MyImagesHandler{
    savingLocation: vscode.Uri;
    imagesList: MyImage[] = [];

    constructor(path: vscode.Uri){
        this.savingLocation = path;
        printToConsole("Create image handeler with " + path + " folder to save images");
    }

    async addImage(varName: string, varRef: number, showImage: boolean, showMat: boolean){
        const session = vscode.debug.activeDebugSession;
        if(session){
            printToConsole("Current debug session is: " + session);
            printToConsole("Requesting from DAP variable with name: " + varName + " and reference: " + varRef);
            const response = await session.customRequest('variables', {variablesReference: varRef});
            printToConsole("Start Handeling response and check image");
            const currentImg = new MyImage(response, this.savingLocation, varName, varRef);

            if(currentImg.valid){
                printToConsole("Current image is valid to show");
                printToConsole("Check if current image showed earlier or not");
                const loc = this.checkImageExists(currentImg);
    
                if(loc === -1){
                    printToConsole("Current image is new, adding it to images list");
                    this.imagesList.push(currentImg);
                }else{
                    printToConsole("Current image exists, replace it with new one"),
                    this.imagesList[loc] = currentImg;
                }
    
                printToConsole("Start reading image from memory using DAP request");
                await currentImg.readImageFromMemory(showImage, showMat);
            }else{
                printToConsole("Current image is not initialized");
                vscode.window.showWarningMessage("Please Initialize variable.");
            }

        }
    }

    async deleteAllImages(){
        for(var i = 0; i < this.imagesList.length; i++){
            printToConsole("deleting image " + this.imagesList[i].variableName + " at " + this.imagesList[i].imagePath);
            this.imagesList[i].deleteImage();
        }
    }

    private checkImageExists(img: MyImage): number{
        var location: number = -1;
        for(var i = 0; i < this.imagesList.length; i++){
            if(this.imagesList[i].variableName === img.variableName){
                location = i;
            }
        }

        return location;
    }
    
}

class MyImage{
    private static openedPanels: Map<string, {panel: vscode.WebviewPanel, groupKey: string}> = new Map<string, {panel: vscode.WebviewPanel, groupKey: string}>();
    private static panelCounter: number = 0;
    private static globalSyncEnabled: boolean = false;

    type: any = cv.CV_8U;
    flags: number = 0;
    dims: number = 0;
    cols: number = 0;
    rows: number = 0;
    startAddress: string = "";
    endAddress: string = "";
    imagePath!: vscode.Uri;
    imageSaved: boolean = false;
    variableName: string = "";
    valid: boolean = false;
    numberOfChannels: number = 0;
    elementSize: number = 0;
    signed: boolean = false;
    isFloat: boolean = false;

    private static isValidViewportPayload(payload: any): boolean{
        if(!payload || typeof payload !== "object"){
            return false;
        }

        return Number.isFinite(payload.scale) && Number.isFinite(payload.offsetX) && Number.isFinite(payload.offsetY);
    }

    static registerSyncedPanel(panel: vscode.WebviewPanel, groupKey: string): string{
        MyImage.panelCounter += 1;
        const panelId = "panel_" + MyImage.panelCounter;
        MyImage.openedPanels.set(panelId, {panel: panel, groupKey: groupKey});

        panel.onDidDispose(() => {
            MyImage.openedPanels.delete(panelId);
        });

        panel.webview.onDidReceiveMessage((message: any) => {
            if(message && message.type === "syncStateChanged"){
                if(typeof message.enabled !== "boolean"){
                    return;
                }

                MyImage.globalSyncEnabled = message.enabled;
                MyImage.openedPanels.forEach((target) => {
                    target.panel.webview.postMessage({
                        type: "applyGlobalSyncState",
                        enabled: MyImage.globalSyncEnabled
                    });
                });
                return;
            }

            if(!message || message.type !== "viewportChanged"){
                return;
            }

            if(!MyImage.globalSyncEnabled){
                return;
            }

            const senderPanelId = message.panelId;
            const senderGroupKey = message.groupKey;
            const payload = message.payload;
            if(typeof senderPanelId !== "string" || typeof senderGroupKey !== "string"){
                return;
            }

            if(!MyImage.isValidViewportPayload(payload)){
                return;
            }

            MyImage.openedPanels.forEach((target, targetPanelId) => {
                if(targetPanelId === senderPanelId){
                    return;
                }

                if(target.groupKey !== senderGroupKey){
                    return;
                }

                target.panel.webview.postMessage({
                    type: "applyViewport",
                    groupKey: senderGroupKey,
                    payload: payload
                });
            });
        });

        return panelId;
    }


    constructor(response: any, folderPath: vscode.Uri, varname: string, varRef: number){
        if("variables" in response){
            const varVal = response.variables;
            printToConsole("Variable members:");

            varVal.forEach(async (element: any) => {
                printToConsole(element.name + " = " + element.value);
                const name = element.name;
                switch (name) {
                    case 'flags':
                        this.flags = parseInt(element.value);
                        break;
                    case 'dims':
                        this.dims = parseInt(element.value);
                        break;
                    case 'rows':
                        this.rows = parseInt(element.value);
                        break;
                    case 'cols':
                        this.cols = parseInt(element.value);
                        break;
                    case 'datastart':
                        this.startAddress = this.getHexFromString(element.value);
                        break;
                    case 'dataend':
                        this.endAddress = this.getHexFromString(element.value);
                        break;
                    default:
                        break;
                }
            });

            this.imagePath = vscode.Uri.joinPath(folderPath, varname + "_" + varRef + ".jpg");
            printToConsole("Image path is: " + this.imagePath);

            this.variableName = varname + "_" + varRef;

            this.type = this.flags&0xFFF;
            if(this.dims !== 0 && this.cols !== 0 && this.rows !== 0){
                this.valid = true;

                if(this.type === cv.CV_8U || this.type === cv.CV_8UC1 || this.type === cv.CV_8UC2 || this.type === cv.CV_8UC3 || this.type === cv.CV_8UC4){
                    this.elementSize = 1;
                    this.signed = false;
                    this.isFloat = false;
                }else if(this.type === cv.CV_8S || this.type === cv.CV_8SC1 || this.type === cv.CV_8SC2 || this.type === cv.CV_8SC3 || this.type === cv.CV_8SC4){
                    this.elementSize = 1;
                    this.signed = true;
                    this.isFloat = false;
                }else if(this.type === cv.CV_16U || this.type === cv.CV_16UC1 || this.type === cv.CV_16UC2 || this.type === cv.CV_16UC3 || this.type === cv.CV_16UC4){
                    this.elementSize = 2;
                    this.signed = false;
                    this.isFloat = false;
                }else if(this.type === cv.CV_16S || this.type === cv.CV_16SC1 || this.type === cv.CV_16SC2 || this.type === cv.CV_16SC3 || this.type === cv.CV_16SC4){
                    this.elementSize = 2;
                    this.signed = true;
                    this.isFloat = false;
                }else if(this.type === cv.CV_32S || this.type === cv.CV_32SC1 || this.type === cv.CV_32SC2 || this.type === cv.CV_32SC3 || this.type === cv.CV_32SC4){
                    this.elementSize = 4;
                    this.signed = true;
                    this.isFloat = false;
                }else if(this.type === cv.CV_32F || this.type === cv.CV_32FC1 || this.type === cv.CV_32FC2 || this.type === cv.CV_32FC3 || this.type === cv.CV_32FC4){
                    this.elementSize = 4;
                    this.signed = true;
                    this.isFloat = true;
                }else if(this.type === cv.CV_64F || this.type === cv.CV_64FC1 || this.type === cv.CV_64FC2 || this.type === cv.CV_64FC3 || this.type === cv.CV_64FC4){
                    this.elementSize = 8;
                    this.signed = true;
                    this.isFloat = true;
                }

                printToConsole("Image type is: " + this.type);
                printToConsole("Image element size: " + this.elementSize);
                printToConsole("Image element signed: " + this.signed);
                printToConsole("Image is float: " + this.isFloat);

                const numberOfBytes: number = parseInt(this.endAddress) - parseInt(this.startAddress);
                printToConsole("Image data size is: " + numberOfBytes + " byte");
                if(this.elementSize !== 0){
                    this.numberOfChannels = numberOfBytes/(this.cols*this.rows*this.elementSize);
                    printToConsole("Image number of channels are: " + this.numberOfChannels + " channel");
                }
                return;
            }else{
                printToConsole("Image dimentions are zero");
                printToConsole("Image dims: " + this.dims);
                printToConsole("Image cols: " + this.cols);
                printToConsole("Image rows: " + this.rows);
            }
            
        }
    }

    async readImageFromMemory(viewImage: boolean, viewMat: boolean){
        const session = vscode.debug.activeDebugSession;

        if(session){
            try{
                const numberOfBytes: number = parseInt(this.endAddress) - parseInt(this.startAddress);
                printToConsole("Start reading image data starting from: " + this.startAddress + " with " + numberOfBytes + " byte");
                const response = await session.customRequest('readMemory', {memoryReference: this.startAddress, offset: 0, count: numberOfBytes});
                printToConsole("data request result is: " + response);
                let imageArray: number[] = this.decodeImage(response.data);
                
    
                if(viewImage && viewMat){
                    printToConsole("convert array to preview image");
                    await this.saveDisplayImage(imageArray);

                    printToConsole("Create HTML webview");
                    const panel = vscode.window.createWebviewPanel("imageMat", this.variableName, vscode.ViewColumn.Two, {
                        enableScripts: true,
                        retainContextWhenHidden: true
                    });
                    const syncGroupKey = this.getSyncGroupKey();
                    const panelId = MyImage.registerSyncedPanel(panel, syncGroupKey);
                    printToConsole("Setting HTML to webview");
                    panel.webview.html = this.getHtml(panel.webview.asWebviewUri(this.imagePath), imageArray, true, true, panelId, syncGroupKey, MyImage.globalSyncEnabled);
                }else if(viewImage){
                    printToConsole("convert array to preview image");
                    await this.saveDisplayImage(imageArray);
                    printToConsole("Create HTML webview");
                    const panel = vscode.window.createWebviewPanel("imageMat", this.variableName, vscode.ViewColumn.Two, {
                        enableScripts: true,
                        retainContextWhenHidden: true
                    });
                    const syncGroupKey = this.getSyncGroupKey();
                    const panelId = MyImage.registerSyncedPanel(panel, syncGroupKey);
                    printToConsole("Setting HTML to webview");
                    panel.webview.html = this.getHtml(panel.webview.asWebviewUri(this.imagePath), imageArray, true, false, panelId, syncGroupKey, MyImage.globalSyncEnabled);
                }else if(viewMat){
                    printToConsole("Create HTML webview");
                    const panel = vscode.window.createWebviewPanel("imageMat", this.variableName, vscode.ViewColumn.Two, {
                        enableScripts: true,
                        retainContextWhenHidden: true
                    });
                    printToConsole("Setting HTML to webview");
                    panel.webview.html = this.getHtml(panel.webview.asWebviewUri(this.imagePath), imageArray, false, true, "", "", MyImage.globalSyncEnabled);
                }
            }catch(e: any){
                if('message' in e){
                    vscode.window.showErrorMessage("Error Handling image " + e.message);
                }else{
                    vscode.window.showErrorMessage("Error Handling image " + e);
                }
            }
        }
    }

    private getSyncGroupKey(): string{
        return this.rows + "x" + this.cols;
    }

    private getHtml(imgUri: vscode.Uri, dataBuffer: number[], showImage: boolean, showMatrix: boolean, panelId: string, syncGroupKey: string, initialGlobalSyncEnabled: boolean): string{
        let tablesString = "";

        if(showMatrix){
            tablesString += "<table><thead><tr><th>#</th><th>" + Array.from({length: this.cols}, (value, index) => index).join("</th><th>") + "</th></tr></thead><tbody>";

            for(var j = 0; j < this.rows; j++){
                const currentRawStartIndex = j*this.cols;
                const currentRawEndIndex = currentRawStartIndex + this.cols*this.numberOfChannels;
                let rowElements = [];
                for(var i = currentRawStartIndex; i < currentRawEndIndex; i += this.numberOfChannels){
                    rowElements.push(dataBuffer.slice(i, i+this.numberOfChannels).join(','));
                }
                tablesString += '<tr><th>' + j + '</th><td>' + rowElements.join("</td><td>") + "</td></tr>";
            }

            tablesString += "</tbody></table>";
        }

        let imageTag = "";
        if(showImage){
            imageTag = `<h1>Image</h1>
            <div class="zoom-toolbar">
                <button id="zoom-out" type="button">-</button>
                <button id="zoom-in" type="button">+</button>
                <button id="zoom-reset" type="button">Reset</button>
                <button id="sync-toggle" type="button" aria-pressed="false">Sync Off</button>
                <span id="zoom-label">100%</span>
            </div>
            <div class="image-stage" id="image-stage">
                <img id="mat-image" src="${imgUri}"/>
                <canvas id="matrix-overlay"></canvas>
            </div>`;
        }

        let matrixTag = "";
        if(showMatrix){
            matrixTag = `<h1>Image Matrix</h1>
            <p style="font-size:160%;">Image is ${this.rows}x${this.cols}x${this.numberOfChannels}</p>
            ${tablesString}`;
        }

        let result = `<!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Display image matrix</title>
            <style>
                body {
                    margin: 0;
                    padding: 0 0 56px 0;
                }
                h1 {
                    margin: 10px 0;
                }
                .image-stage {
                    position: relative;
                    width: calc(100vw - 24px);
                    height: calc(100vh - 180px);
                    min-height: 320px;
                    border: 1px solid var(--vscode-tree-tableColumnsBorder);
                    overflow: hidden;
                    background: var(--vscode-editor-background);
                    cursor: grab;
                    user-select: none;
                }
                .image-stage.dragging {
                    cursor: grabbing;
                }
                #mat-image {
                    position: absolute;
                    top: 0;
                    left: 0;
                    max-width: none;
                    transform-origin: top left;
                    -webkit-user-drag: none;
                    image-rendering: -moz-crisp-edges;
                    image-rendering: pixelated;
                    image-rendering: crisp-edges;
                }
                #matrix-overlay {
                    position: absolute;
                    top: 0;
                    left: 0;
                    width: 100%;
                    height: 100%;
                    display: none;
                    pointer-events: none;
                }
                .zoom-toolbar {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    margin-bottom: 8px;
                }
                .zoom-toolbar button {
                    border: 1px solid var(--vscode-tree-tableColumnsBorder);
                    background: var(--vscode-button-background);
                    color: var(--vscode-button-foreground);
                    padding: 2px 8px;
                    cursor: pointer;
                }
                #sync-toggle.sync-on {
                    background: var(--vscode-button-secondaryBackground);
                    color: var(--vscode-button-secondaryForeground);
                    border-color: var(--vscode-focusBorder);
                }
                .zoom-toolbar span {
                    min-width: 56px;
                }
                .pixel-footer {
                    position: fixed;
                    left: 12px;
                    bottom: 12px;
                    z-index: 10;
                    padding: 6px 10px;
                    border: 1px solid var(--vscode-tree-tableColumnsBorder);
                    background: var(--vscode-editor-background);
                    color: var(--vscode-editor-foreground);
                    font-size: 13px;
                }
                table {
                    font-size: 125%;
                    white-space: nowrap;
                    margin: 0;
                    border: none;
                    border-collapse: separate;
                    border-spacing: 0;
                    table-layout: fixed;
                    border: 1px solid var(--vscode-tree-tableColumnsBorder);
                }
                table td,
                table th {
                    border: 1px solid var(--vscode-tree-tableColumnsBorder);
                    padding: 0.5rem 1rem;
                }
                table thead th {
                    padding: 3px;
                    position: sticky;
                    top: 0;
                    z-index: 1;
                    width: 25vw;
                    background: var(--vscode-editor-background);
                }
                table td {
                    background: var(--vscode-editor-background);
                    padding: 4px 5px;
                    text-align: center;
                }
                table tbody th {
                    font-weight: 100;
                    font-style: italic;
                    text-align: left;
                    position: relative;
                }
                table thead th:first-child {
                    position: sticky;
                    left: 0;
                    z-index: 2;
                }
                table tbody th {
                    position: sticky;
                    left: 0;
                    background: var(--vscode-editor-background);
                    z-index: 1;
                }
            </style>
        </head>
        <body>
            ${imageTag}
            ${matrixTag}
            <canvas id="pixel-canvas" style="display:none;"></canvas>
            <div id="pixel-value" class="pixel-footer">Pixel: -</div>
            <script>
                (function () {
                    const channels = ${this.numberOfChannels};
                    const rawData = ${JSON.stringify(dataBuffer)};
                    const panelId = '${panelId}';
                    const syncGroupKey = '${syncGroupKey}';
                    const initialGlobalSyncEnabled = ${initialGlobalSyncEnabled ? "true" : "false"};
                    const vscodeApi = (typeof acquireVsCodeApi === 'function') ? acquireVsCodeApi() : undefined;
                    const savedState = vscodeApi ? vscodeApi.getState() : undefined;
                    const image = document.getElementById('mat-image');
                    const stage = document.getElementById('image-stage');
                    const canvas = document.getElementById('pixel-canvas');
                    const matrixOverlay = document.getElementById('matrix-overlay');
                    const footer = document.getElementById('pixel-value');
                    const zoomInBtn = document.getElementById('zoom-in');
                    const zoomOutBtn = document.getElementById('zoom-out');
                    const zoomResetBtn = document.getElementById('zoom-reset');
                    const syncToggleBtn = document.getElementById('sync-toggle');
                    const zoomLabel = document.getElementById('zoom-label');

                    if (!image || !stage || !canvas || !matrixOverlay || !footer) {
                        return;
                    }

                    const ctx = canvas.getContext('2d');
                    const overlayCtx = matrixOverlay.getContext('2d');
                    if (!ctx || !overlayCtx) {
                        return;
                    }

                    let scale = 1;
                    const minScale = 0.1;
                    const maxScale = 80;
                    const matrixModeScale = 60;
                    const step = 0.1;
                    let offsetX = 0;
                    let offsetY = 0;
                    let dragging = false;
                    let dragStartX = 0;
                    let dragStartY = 0;
                    let applyingRemoteViewport = false;
                    let pendingSyncTimer = 0;
                    let syncEnabled = initialGlobalSyncEnabled;
                    const hasSavedViewport = !!(savedState && Number.isFinite(savedState.scale) && Number.isFinite(savedState.offsetX) && Number.isFinite(savedState.offsetY));
                    if (hasSavedViewport) {
                        scale = savedState.scale;
                        offsetX = savedState.offsetX;
                        offsetY = savedState.offsetY;
                    }

                    function updateSyncToggleUi() {
                        if (!syncToggleBtn) {
                            return;
                        }

                        if (syncEnabled) {
                            syncToggleBtn.classList.add('sync-on');
                            syncToggleBtn.setAttribute('aria-pressed', 'true');
                            syncToggleBtn.textContent = 'Sync On';
                        } else {
                            syncToggleBtn.classList.remove('sync-on');
                            syncToggleBtn.setAttribute('aria-pressed', 'false');
                            syncToggleBtn.textContent = 'Sync Off';
                        }
                    }

                    function clampOffsets() {
                        const stageRect = stage.getBoundingClientRect();
                        if (image.naturalWidth === 0 || image.naturalHeight === 0 || stageRect.width <= 0 || stageRect.height <= 0) {
                            return;
                        }

                        const scaledWidth = image.naturalWidth * scale;
                        const scaledHeight = image.naturalHeight * scale;

                        if (scaledWidth <= stageRect.width) {
                            offsetX = (stageRect.width - scaledWidth) / 2;
                        } else {
                            offsetX = Math.min(0, Math.max(stageRect.width - scaledWidth, offsetX));
                        }

                        if (scaledHeight <= stageRect.height) {
                            offsetY = (stageRect.height - scaledHeight) / 2;
                        } else {
                            offsetY = Math.min(0, Math.max(stageRect.height - scaledHeight, offsetY));
                        }
                    }

                    function resizeOverlayCanvas() {
                        const stageRect = stage.getBoundingClientRect();
                        const width = Math.max(1, Math.floor(stageRect.width));
                        const height = Math.max(1, Math.floor(stageRect.height));
                        const dpr = window.devicePixelRatio || 1;
                        const targetWidth = Math.floor(width * dpr);
                        const targetHeight = Math.floor(height * dpr);

                        if (matrixOverlay.width !== targetWidth || matrixOverlay.height !== targetHeight) {
                            matrixOverlay.width = targetWidth;
                            matrixOverlay.height = targetHeight;
                            matrixOverlay.style.width = width + 'px';
                            matrixOverlay.style.height = height + 'px';
                        }

                        overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
                    }

                    function getRawPixel(x, y) {
                        const start = (y * image.naturalWidth + x) * channels;
                        const pixel = [];
                        for (let channel = 0; channel < channels; channel++) {
                            pixel.push(rawData[start + channel]);
                        }
                        return pixel;
                    }

                    function formatRawValue(value) {
                        if (typeof value !== 'number') {
                            return '' + value;
                        }

                        if (!Number.isFinite(value)) {
                            return '' + value;
                        }

                        if (Number.isInteger(value)) {
                            return '' + value;
                        }

                        const abs = Math.abs(value);
                        if ((abs > 0 && abs < 0.0001) || abs >= 1000000) {
                            return value.toExponential(6);
                        }

                        return value.toFixed(6).replace(/\.?0+$/, '');
                    }

                    function formatOverlayValue(value) {
                        if (typeof value !== 'number') {
                            return '' + value;
                        }

                        if (!Number.isFinite(value)) {
                            return '' + value;
                        }

                        if (Number.isInteger(value)) {
                            return '' + value;
                        }

                        return value.toFixed(4);
                    }

                    function getCellText(rawPixel) {
                        return rawPixel.map(function (value) {
                            return formatOverlayValue(value);
                        }).join(',');
                    }

                    function getCellTextColor(pixel) {
                        const luminance = 0.2126 * pixel[0] + 0.7152 * pixel[1] + 0.0722 * pixel[2];
                        return luminance > 140 ? '#111111' : '#f5f5f5';
                    }

                    function renderMatrixOverlay() {
                        const matrixMode = scale >= matrixModeScale;
                        if (!matrixMode) {
                            matrixOverlay.style.display = 'none';
                            image.style.visibility = 'visible';
                            return;
                        }

                        resizeOverlayCanvas();
                        matrixOverlay.style.display = 'block';
                        image.style.visibility = 'hidden';

                        const stageRect = stage.getBoundingClientRect();
                        overlayCtx.clearRect(0, 0, stageRect.width, stageRect.height);

                        const startX = Math.max(0, Math.floor((-offsetX) / scale));
                        const endX = Math.min(image.naturalWidth - 1, Math.ceil((stageRect.width - offsetX) / scale));
                        const startY = Math.max(0, Math.floor((-offsetY) / scale));
                        const endY = Math.min(image.naturalHeight - 1, Math.ceil((stageRect.height - offsetY) / scale));

                        const fontSize = Math.max(8, Math.min(24, Math.floor(scale / (channels === 1 ? 2.2 : 5.2))));
                        const textPadding = Math.max(2, Math.floor(scale * 0.08));
                        const textMaxWidth = Math.max(1, scale - textPadding * 2);
                        overlayCtx.textAlign = 'center';
                        overlayCtx.textBaseline = 'middle';
                        overlayCtx.font = '600 ' + fontSize + 'px sans-serif';

                        for (let y = startY; y <= endY; y++) {
                            for (let x = startX; x <= endX; x++) {
                                const displayPixel = ctx.getImageData(x, y, 1, 1).data;
                                const rawPixel = getRawPixel(x, y);
                                const cellX = offsetX + x * scale;
                                const cellY = offsetY + y * scale;

                                overlayCtx.fillStyle = 'rgb(' + displayPixel[0] + ',' + displayPixel[1] + ',' + displayPixel[2] + ')';
                                overlayCtx.fillRect(cellX, cellY, scale, scale);

                                overlayCtx.strokeStyle = 'rgba(0,0,0,0.28)';
                                overlayCtx.strokeRect(cellX, cellY, scale, scale);

                                overlayCtx.save();
                                overlayCtx.beginPath();
                                overlayCtx.rect(cellX + 1, cellY + 1, Math.max(1, scale - 2), Math.max(1, scale - 2));
                                overlayCtx.clip();
                                overlayCtx.fillStyle = getCellTextColor(displayPixel);
                                overlayCtx.fillText(getCellText(rawPixel), cellX + scale / 2, cellY + scale / 2, textMaxWidth);
                                overlayCtx.restore();
                            }
                        }
                    }

                    function sendViewportToExtension() {
                        if (!vscodeApi || !panelId || !syncGroupKey) {
                            return;
                        }

                        if (!syncEnabled) {
                            return;
                        }

                        if (applyingRemoteViewport) {
                            return;
                        }

                        vscodeApi.postMessage({
                            type: 'viewportChanged',
                            panelId: panelId,
                            groupKey: syncGroupKey,
                            payload: {
                                scale: scale,
                                offsetX: offsetX,
                                offsetY: offsetY
                            }
                        });
                    }

                    function sendGlobalSyncStateToExtension() {
                        if (!vscodeApi) {
                            return;
                        }

                        vscodeApi.postMessage({
                            type: 'syncStateChanged',
                            enabled: syncEnabled
                        });
                    }

                    function setSyncEnabled(nextEnabled, notifyExtension) {
                        syncEnabled = !!nextEnabled;
                        updateSyncToggleUi();
                        persistViewportState();

                        if (notifyExtension) {
                            sendGlobalSyncStateToExtension();
                        }
                    }

                    function persistViewportState() {
                        if (!vscodeApi) {
                            return;
                        }

                        vscodeApi.setState({
                            scale: scale,
                            offsetX: offsetX,
                            offsetY: offsetY
                        });
                    }

                    function scheduleViewportSync() {
                        if (pendingSyncTimer) {
                            clearTimeout(pendingSyncTimer);
                        }

                        pendingSyncTimer = setTimeout(function () {
                            pendingSyncTimer = 0;
                            sendViewportToExtension();
                        }, 16);
                    }

                    function updateTransform(emitSync) {
                        const shouldEmitSync = emitSync !== false;
                        clampOffsets();
                        image.style.transform = 'translate(' + offsetX + 'px, ' + offsetY + 'px) scale(' + scale + ')';
                        if (zoomLabel) {
                            zoomLabel.textContent = Math.round(scale * 100) + '%';
                        }
                        renderMatrixOverlay();
                        persistViewportState();

                        if (shouldEmitSync) {
                            scheduleViewportSync();
                        }
                    }

                    function fitImageToStage() {
                        const stageRect = stage.getBoundingClientRect();
                        if (stageRect.width <= 0 || stageRect.height <= 0 || image.naturalWidth === 0 || image.naturalHeight === 0) {
                            return;
                        }

                        // Allow upscaling tiny images to fit the viewport, then clamp by maxScale.
                        const fitScale = Math.min(stageRect.width / image.naturalWidth, stageRect.height / image.naturalHeight);
                        scale = Math.max(minScale, Math.min(maxScale, fitScale));
                        offsetX = (stageRect.width - image.naturalWidth * scale) / 2;
                        offsetY = (stageRect.height - image.naturalHeight * scale) / 2;
                        updateTransform();
                    }

                    function applyZoom(nextScale, clientX, clientY) {
                        const stageRect = stage.getBoundingClientRect();
                        const clampedScale = Math.max(minScale, Math.min(maxScale, nextScale));
                        if (clampedScale === scale) {
                            return;
                        }

                        const centerX = typeof clientX === 'number' ? (clientX - stageRect.left) : stageRect.width / 2;
                        const centerY = typeof clientY === 'number' ? (clientY - stageRect.top) : stageRect.height / 2;
                        const imageX = (centerX - offsetX) / scale;
                        const imageY = (centerY - offsetY) / scale;

                        scale = clampedScale;
                        offsetX = centerX - imageX * scale;
                        offsetY = centerY - imageY * scale;
                        updateTransform(true);
                    }

                    function showPixelValue(event) {
                        if (canvas.width === 0 || canvas.height === 0) {
                            return;
                        }

                        const stageRect = stage.getBoundingClientRect();
                        const localX = event.clientX - stageRect.left;
                        const localY = event.clientY - stageRect.top;
                        const x = Math.floor((localX - offsetX) / scale);
                        const y = Math.floor((localY - offsetY) / scale);

                        if (x < 0 || y < 0 || x >= image.naturalWidth || y >= image.naturalHeight) {
                            footer.textContent = 'Pixel: -';
                            return;
                        }

                        const rawPixel = getRawPixel(x, y);
                        const values = rawPixel.map(function (value) {
                            return formatRawValue(value);
                        }).join(', ');
                        footer.textContent = 'Pixel (' + x + ', ' + y + ') Raw: ' + values;
                    }

                    image.addEventListener('dragstart', function (event) {
                        event.preventDefault();
                    });

                    image.addEventListener('load', function () {
                        canvas.width = image.naturalWidth;
                        canvas.height = image.naturalHeight;
                        ctx.drawImage(image, 0, 0);
                        resizeOverlayCanvas();
                        if (hasSavedViewport) {
                            scale = Math.max(minScale, Math.min(maxScale, scale));
                            updateTransform(false);
                        } else {
                            fitImageToStage();
                        }
                    });

                    window.addEventListener('resize', function () {
                        resizeOverlayCanvas();
                        updateTransform(false);
                    });

                    window.addEventListener('message', function (event) {
                        const message = event.data;
                        if (message && message.type === 'applyGlobalSyncState') {
                            if (typeof message.enabled !== 'boolean') {
                                return;
                            }

                            setSyncEnabled(message.enabled, false);
                            return;
                        }

                        if (!message || message.type !== 'applyViewport') {
                            return;
                        }

                        if (message.groupKey !== syncGroupKey) {
                            return;
                        }

                        const payload = message.payload;
                        if (!payload || !Number.isFinite(payload.scale) || !Number.isFinite(payload.offsetX) || !Number.isFinite(payload.offsetY)) {
                            return;
                        }

                        if (!syncEnabled) {
                            return;
                        }

                        applyingRemoteViewport = true;
                        scale = Math.max(minScale, Math.min(maxScale, payload.scale));
                        offsetX = payload.offsetX;
                        offsetY = payload.offsetY;
                        updateTransform(false);
                        applyingRemoteViewport = false;
                    });

                    if (zoomInBtn) {
                        zoomInBtn.addEventListener('click', function () {
                            applyZoom(scale + step);
                        });
                    }
                    if (zoomOutBtn) {
                        zoomOutBtn.addEventListener('click', function () {
                            applyZoom(scale - step);
                        });
                    }
                    if (zoomResetBtn) {
                        zoomResetBtn.addEventListener('click', function () {
                            fitImageToStage();
                        });
                    }
                    if (syncToggleBtn) {
                        syncToggleBtn.addEventListener('click', function () {
                            setSyncEnabled(!syncEnabled, true);
                            if (syncEnabled) {
                                sendViewportToExtension();
                            }
                        });
                    }

                    updateSyncToggleUi();

                    stage.addEventListener('wheel', function (event) {
                        event.preventDefault();
                        const wheelDelta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
                        const ticks = Math.max(1, Math.abs(wheelDelta) / 100);
                        const zoomFactor = Math.pow(1.1, ticks);
                        const nextScale = wheelDelta < 0 ? scale * zoomFactor : scale / zoomFactor;
                        applyZoom(nextScale, event.clientX, event.clientY);
                    }, { passive: false });

                    stage.addEventListener('mousedown', function (event) {
                        if (event.button !== 0) {
                            return;
                        }
                        dragging = true;
                        dragStartX = event.clientX;
                        dragStartY = event.clientY;
                        stage.classList.add('dragging');
                    });

                    window.addEventListener('mousemove', function (event) {
                        if (!dragging) {
                            return;
                        }

                        const dx = event.clientX - dragStartX;
                        const dy = event.clientY - dragStartY;
                        dragStartX = event.clientX;
                        dragStartY = event.clientY;
                        offsetX += dx;
                        offsetY += dy;
                        updateTransform(true);
                    });

                    window.addEventListener('mouseup', function () {
                        if (!dragging) {
                            return;
                        }
                        dragging = false;
                        stage.classList.remove('dragging');
                    });

                    stage.addEventListener('mousemove', function (event) {
                        showPixelValue(event);
                    });

                    stage.addEventListener('mouseleave', function () {
                        if (!dragging) {
                            footer.textContent = 'Pixel: -';
                        }
                    });
                })();
            </script>
        </body>
        </html>`;

        return result;
    }

    private async saveDisplayImage(dataBuffer: number[]): Promise<void>{
        const rgbaBuffer = this.createRgbaBufferForPreview(dataBuffer);
        const image = new Jimp({width: this.cols, height: this.rows, data: rgbaBuffer});
        await image.writeAsync(this.imagePath.fsPath);
        this.imageSaved = true;
    }

    private createRgbaBufferForPreview(dataBuffer: number[]): Buffer{
        const pixelCount = this.rows*this.cols;
        const channels = this.numberOfChannels;
        const normalized = this.normalizeImageDataForPreview(dataBuffer);
        const rgbaBuffer = Buffer.alloc(pixelCount*4);

        for(let i = 0; i < pixelCount; i++){
            const srcIndex = i*channels;
            const dstIndex = i*4;
            const c0 = normalized[srcIndex] ?? 0;
            const c1 = normalized[srcIndex + 1] ?? 0;
            const c2 = normalized[srcIndex + 2] ?? 0;
            const c3 = normalized[srcIndex + 3] ?? 255;

            if(channels === 1){
                rgbaBuffer[dstIndex] = c0;
                rgbaBuffer[dstIndex + 1] = c0;
                rgbaBuffer[dstIndex + 2] = c0;
                rgbaBuffer[dstIndex + 3] = 255;
            }else if(channels === 2){
                rgbaBuffer[dstIndex] = c0;
                rgbaBuffer[dstIndex + 1] = c0;
                rgbaBuffer[dstIndex + 2] = c0;
                rgbaBuffer[dstIndex + 3] = c1;
            }else if(channels === 3){
                rgbaBuffer[dstIndex] = c2;
                rgbaBuffer[dstIndex + 1] = c1;
                rgbaBuffer[dstIndex + 2] = c0;
                rgbaBuffer[dstIndex + 3] = 255;
            }else{
                rgbaBuffer[dstIndex] = c2;
                rgbaBuffer[dstIndex + 1] = c1;
                rgbaBuffer[dstIndex + 2] = c0;
                rgbaBuffer[dstIndex + 3] = c3;
            }
        }

        return rgbaBuffer;
    }

    private normalizeImageDataForPreview(dataBuffer: number[]): Uint8Array{
        const channels = this.numberOfChannels;
        const expectedLength = this.rows*this.cols*channels;
        const normalized = new Uint8Array(expectedLength);

        if(channels <= 0 || expectedLength <= 0){
            return normalized;
        }

        const shouldNormalize = this.isFloat || this.signed || this.elementSize > 1;
        if(!shouldNormalize){
            for(let i = 0; i < expectedLength; i++){
                normalized[i] = this.clampToByte(dataBuffer[i]);
            }
            return normalized;
        }

        const channelMin = new Array<number>(channels).fill(Number.POSITIVE_INFINITY);
        const channelMax = new Array<number>(channels).fill(Number.NEGATIVE_INFINITY);

        for(let i = 0; i < expectedLength; i += channels){
            for(let channel = 0; channel < channels; channel++){
                const value = dataBuffer[i + channel];
                if(!Number.isFinite(value)){
                    continue;
                }
                if(value < channelMin[channel]){
                    channelMin[channel] = value;
                }
                if(value > channelMax[channel]){
                    channelMax[channel] = value;
                }
            }
        }

        for(let channel = 0; channel < channels; channel++){
            if(!Number.isFinite(channelMin[channel]) || !Number.isFinite(channelMax[channel])){
                channelMin[channel] = 0;
                channelMax[channel] = 0;
            }
        }

        const floatUnitRange = this.isFloat
            && channelMin.every((value) => value >= 0)
            && channelMax.every((value) => value <= 1);

        for(let i = 0; i < expectedLength; i += channels){
            for(let channel = 0; channel < channels; channel++){
                const value = dataBuffer[i + channel];
                const finiteValue = Number.isFinite(value) ? value : 0;
                let mapped = 0;

                if(floatUnitRange){
                    mapped = finiteValue*255;
                }else{
                    const range = channelMax[channel] - channelMin[channel];
                    mapped = range > 0 ? ((finiteValue - channelMin[channel])*255)/range : finiteValue;
                }

                normalized[i + channel] = this.clampToByte(mapped);
            }
        }

        return normalized;
    }

    private clampToByte(value: number): number{
        if(!Number.isFinite(value) || value <= 0){
            return 0;
        }

        if(value >= 255){
            return 255;
        }

        return Math.round(value);
    }


    private decodeImage(responseBuffer: string): number[]{
        let initialized = false;
        let result: number[] = new Array<number>(this.numberOfChannels*this.rows*this.cols).fill(0);
        let inputBuffer = Buffer.from(responseBuffer, 'base64');

        if(this.isFloat){
            if(this.elementSize === 4){
                for(var i = 0; i < result.length; i++){
                    result[i] = inputBuffer.readFloatLE(i*this.elementSize);
                }
                initialized = true;
            }else if(this.elementSize === 8){
                for(var i = 0; i < result.length; i++){
                    result[i] = inputBuffer.readDoubleLE(i*this.elementSize);
                }
                initialized = true;
            }
        }else
        {
            if(this.signed){
                for(var i = 0; i < result.length; i++){
                    result[i] = inputBuffer.readIntLE(i*this.elementSize, this.elementSize);
                }
                initialized = true;
            }else{
                for(var i = 0; i < result.length; i++){
                    result[i] = inputBuffer.readUIntLE(i*this.elementSize, this.elementSize);
                }
                initialized = true;
            }
        }

        if(initialized){
            printToConsole("Image buffer is converted successfully");
            return result;
        }
        printToConsole("Image buffer cannot be converted");
        return [];
    }

    private getHexFromString(str: string): string{
        let result = "";
        const hexChars = "0123456789ABCDEFabcdef";

        if(str.charAt(0) === '0' && str.charAt(1).toLowerCase() === 'x'){
            result = "0x";
            for(var i = 2; i < str.length; i++){
                if(hexChars.includes(str.charAt(i))){
                    result += str.charAt(i);
                }else{
                    break;
                }
            }
        }else{
            result = "0x00";
        }

        return result;
    }

    showImage(){
        vscode.commands.executeCommand('vscode.open', this.imagePath, {viewColumn: vscode.ViewColumn.Two, preview: false});
    }

    deleteImage(){
        try{
            if(fs.existsSync(this.imagePath.fsPath)){
                printToConsole("Deleting: " + this.imagePath);
                vscode.workspace.fs.delete(this.imagePath);
            }
        }catch{

        }
    }
}
