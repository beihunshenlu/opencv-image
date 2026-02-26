import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext) {
	try{
		let imagesHandler: import("./myimages").MyImagesHandler | undefined;

		const getSavingFolder = (): vscode.Uri => {
			if(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0){
				const folderUri = vscode.workspace.workspaceFolders[0].uri;
				printToConsole("Workspace folder URI is: " + folderUri);
				return folderUri;
			}

			printToConsole("No workspace folder found. Use global storage URI for temp images.");
			return context.globalStorageUri;
		};

		const getImagesHandler = async (): Promise<import("./myimages").MyImagesHandler> => {
			if(imagesHandler){
				return imagesHandler;
			}

			const folderUri = getSavingFolder();
			await vscode.workspace.fs.createDirectory(folderUri);
			const myImages = await import("./myimages");
			imagesHandler = new myImages.MyImagesHandler(folderUri);
			printToConsole("Created Image Handeler");
			return imagesHandler;
		};

		const getDebugVariableInfo = (variableObject: any): {varName: string, varRef: number} | undefined => {
			if(!variableObject || !variableObject.variable){
				vscode.window.showWarningMessage("No debug variable found.");
				return undefined;
			}

			const variable = variableObject.variable;
			const varName = variable.name;
			const varRef = variable.variablesReference;

			if(typeof varName !== "string" || typeof varRef !== "number"){
				vscode.window.showWarningMessage("Selected debug item is invalid.");
				return undefined;
			}

			return {varName, varRef};
		};
	
		let variableCmd = vscode.commands.registerCommand('opencv-image.image', async (variableObject) =>{
			const info = getDebugVariableInfo(variableObject);
			if(!info){
				return;
			}

			const varName = info.varName;
			const varRef = info.varRef;
			printToConsole("You clicked show image on variable: " + varName);
			printToConsole("Start adding " + varName + "to images list");

			const handler = await getImagesHandler();
			await handler.addImage(varName, varRef, true, false);
		});
	
		let variableCmd2 = vscode.commands.registerCommand('opencv-image.imageandmatrix', async (variableObject) =>{
			const info = getDebugVariableInfo(variableObject);
			if(!info){
				return;
			}

			const varName = info.varName;
			const varRef = info.varRef;
			printToConsole("You clicked show image and matrix on variable: " + varName);
			printToConsole("Start adding " + varName + "to images list");

			const handler = await getImagesHandler();
			await handler.addImage(varName, varRef, true, true);
		});
	
		let variableCmd3 = vscode.commands.registerCommand('opencv-image.matrix', async (variableObject) =>{
			const info = getDebugVariableInfo(variableObject);
			if(!info){
				return;
			}

			const varName = info.varName;
			const varRef = info.varRef;
			printToConsole("You clicked show matrix on variable: " + varName);
			printToConsole("Start adding " + varName + "to images list");

			const handler = await getImagesHandler();
			await handler.addImage(varName, varRef, false, true);
		});
	
		let endDebugDisposable = vscode.debug.onDidTerminateDebugSession(async () => {
			printToConsole("Ending debug session");
			if(imagesHandler){
				await imagesHandler.deleteAllImages();
			}
		});
	
		context.subscriptions.push(variableCmd);
		context.subscriptions.push(variableCmd2);
		context.subscriptions.push(variableCmd3);
		context.subscriptions.push(endDebugDisposable);
	}catch{
		vscode.window.showErrorMessage("Couldnt activate Extension");
	}

}

// This method is called when your extension is deactivated
export function deactivate() {}

export function printToConsole(s: string){
	let extSettings: any = vscode.workspace.getConfiguration().get("conf.settingsEditor.debugSettings");
	if(extSettings && extSettings.prop1){
		vscode.debug.activeDebugConsole.appendLine(s);
	}
}
