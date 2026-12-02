on run
  try
    set statusText to do shell script quoted form of POSIX path of (path to home folder) & ".local/bin/local-ai status"
    display dialog statusText with title "Local AI Cluster" buttons {"OK"} default button "OK"
  on error errorText
    display dialog errorText with title "Local AI Cluster" buttons {"OK"} default button "OK" with icon stop
  end try
end run

