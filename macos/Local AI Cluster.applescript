on run
  try
    set resultText to do shell script quoted form of POSIX path of (path to home folder) & ".local/bin/local-ai toggle --background"
    display notification resultText with title "Local AI Cluster"
  on error errorText number errorNumber
    display notification errorText with title "Local AI Cluster" subtitle "Connection failed"
  end try
end run

