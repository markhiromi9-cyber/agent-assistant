'use strict';

const { workspaceDisplay } = require('./conversation-display.cjs');

class ProjectLabels {
  constructor() {}
  async read(cwd) {
    return workspaceDisplay(cwd);
  }
}

module.exports = { ProjectLabels };
