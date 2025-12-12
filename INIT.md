Create a node program.

The source files should be typescript.

The goal is this program is to watch a list of folders or files for changes. Every time a change to a file in those trees is written to disk, we must log metadata about the change:
<filename> <timestamp> <absolute line numbers written>

We should write a log file for each unique file that is written to disk in the current directory. We will need to alias the file names with short names to condense their full paths down. We should also write a directory of these aliases as a separate file.

This program should use FSWatcher from the 'fs' module.

Don't forget to also create a .gitignore file.
