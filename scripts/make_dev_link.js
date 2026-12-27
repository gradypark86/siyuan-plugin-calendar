/*
 * Copyright (c) 2024 by frostime. All Rights Reserved.
 * @Author       : frostime
 * @Date         : 2023-07-15 15:31:31
 * @FilePath: \plugin-blinko-sync-helper\scripts\make_dev_link.js
 * @LastEditTime: 2026-01-12 18:48
 * @Description  : 
 */
// make_dev_link.js
import fs from 'fs';
import { log, error, getSiYuanDir, chooseTarget, getThisPluginName, makeSymbolicLink } from './utils.js';

let targetDir = process.env.SIYUAN_PLUGIN_DIR?.trim() || '';

/**
 * 1. Get the parent directory to install the plugin
 */
if (targetDir === '') {
    const workspaces = await getSiYuanDir();
    if (!workspaces?.length) {
        error('Start SiYuan or set SIYUAN_PLUGIN_DIR to the plugins directory.');
        process.exit(1);
    }
    targetDir = await chooseTarget(workspaces);
}
log(`SiYuan plugin directory: ${targetDir}`);
if (!fs.existsSync(targetDir)) {
    error(`Failed! Plugin directory not exists: "${targetDir}"`);
    error('Please set SIYUAN_PLUGIN_DIR to the plugins directory.');
    process.exit(1);
}

/**
 * 2. The dev directory, which contains the compiled plugin code
 */
const devDir = `${process.cwd()}/dev`;
if (!fs.existsSync(devDir)) {
    fs.mkdirSync(devDir);
}


/**
 * 3. The target directory to make symbolic link to dev directory
 */
const name = getThisPluginName();
if (name === null) {
    process.exit(1);
}
const targetPath = `${targetDir}/${name}`;

/**
 * 4. Make symbolic link
 */
makeSymbolicLink(devDir, targetPath);
