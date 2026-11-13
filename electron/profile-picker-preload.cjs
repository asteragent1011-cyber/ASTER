"use strict";
// Bridge for the launch-time profile picker (profile-picker.html) only. It
// can list profiles (never passcode hashes) and choose one; main.mjs checks
// that every call comes from the picker's own window.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("asterProfilePicker", {
  state: () => ipcRenderer.invoke("profile-picker:state"),
  choose: (id, passcode) => ipcRenderer.invoke("profile-picker:choose", id, passcode),
  emailStart: email => ipcRenderer.invoke("profile-picker:email-start", email),
  emailVerify: (email, code) => ipcRenderer.invoke("profile-picker:email-verify", email, code),
  setPin: (id, pin) => ipcRenderer.invoke("profile-picker:set-pin", id, pin),
  accountStart: input => ipcRenderer.invoke("profile-picker:account-start", input),
  accountWait: ticket => ipcRenderer.invoke("profile-picker:account-wait", ticket),
  accountCancel: ticket => ipcRenderer.invoke("profile-picker:account-cancel", ticket),
});
