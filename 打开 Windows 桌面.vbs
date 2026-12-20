Option Explicit
Dim fso, shell, here, node
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = here
node = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
If Not fso.FileExists(node) Then node = "node.exe"
If fso.FileExists(here & "\runtime\node.exe") Then node = here & "\runtime\node.exe"
shell.Run Chr(34) & node & Chr(34) & " server\main.mjs --open --desktop", 0, False

